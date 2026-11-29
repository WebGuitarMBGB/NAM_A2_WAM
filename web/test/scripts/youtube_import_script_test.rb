require "test_helper"
require "open3"

# public/youtube-import.sh, run with stand-ins for yt-dlp and curl: no network.
class YoutubeImportScriptTest < ActiveSupport::TestCase
  SCRIPT = Rails.root.join("public/youtube-import.sh").to_s
  UPLOAD = "https://fretwork.eu/api/audio_imports/42/upload"

  setup do
    skip "the script is for macOS" unless RUBY_PLATFORM.include?("darwin")
    @home = Dir.mktmpdir("fretwork-home")
    @bin = File.join(@home, "bin")
    FileUtils.mkdir_p([ @bin, File.join(@home, "Library/Caches/Fretwork") ])
    # curl: logs its arguments, one per line. Downloads of Deno's zip get a
    # zip holding a fake deno, its checksum file the matching sum (or $BAD_SUM).
    stub("curl", <<~'SH')
      printf '%s\n' "$@" --- >> "$HOME/curl.log"
      out=""; url=""
      while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift ;; *) url="$1" ;; esac; shift; done
      case "$url" in
        *.zip) dir=$(mktemp -d); printf '#!/bin/sh\n' > "$dir/deno"; (cd "$dir" && /usr/bin/zip -q "$out" deno) ;;
        *.sha256sum) printf '%s  deno.zip\n' "${BAD_SUM:-$(shasum -a 256 "${out%.sha256sum}" | awk '{ print $1 }')}" > "$out" ;;
      esac
    SH
    stub("deno", "exit 0")
  end

  teardown { FileUtils.rm_rf(@home) if @home }

  def stub(name, body, path: File.join(@bin, name))
    File.write(path, "#!/bin/sh\n#{body}\n")
    File.chmod(0o755, path)
  end

  def ytdlp(body) = stub("yt-dlp_macos", body, path: File.join(@home, "Library/Caches/Fretwork/yt-dlp_macos"))

  def run_script(*args, env: {})
    Open3.capture3({ "HOME" => @home, "PATH" => "#{@bin}:/usr/bin:/bin", **env }, "sh", SCRIPT, *args)
  end

  def curl_calls = File.read(File.join(@home, "curl.log")).split("---\n").map(&:lines).map { |lines| lines.map(&:chomp) }

  def cache(name) = File.join(@home, "Library/Caches/Fretwork", name)

  # yt-dlp stand-in that records its arguments and fetches nothing.
  def recording_ytdlp = ytdlp(%(printf '%s\\n' "$@" > "$HOME/ytdlp.log"))

  def ytdlp_args = File.read(File.join(@home, "ytdlp.log")).lines.map(&:chomp)

  test "uploads the fetched audio and its title with the token" do
    # Writes the file and the title where the script asked for them.
    ytdlp(<<~SH)
      while [ $# -gt 0 ]; do
        case "$1" in
          --print-to-file) shift 2; printf 'My song\\n' > "$1" ;;
          -o) shift; out=$(printf '%s' "$1" | sed 's/%(ext)s/m4a/'); printf 'audio' > "$out" ;;
        esac
        shift
      done
    SH
    _out, errors, status = run_script("https://youtu.be/9rPbKNMjuzI", UPLOAD, "secret")
    assert status.success?, errors
    call = curl_calls.last
    assert_includes call, "Authorization: Bearer secret"
    assert_includes call, "title=My song"
    assert_equal UPLOAD, call.last
    assert(call.any? { |arg| arg.match?(%r{\Aaudio=@.+/audio\.m4a\z}) })
    assert_match(/My song" is ready/, errors)
  end

  test "reports yt-dlp's error to the import and fails" do
    ytdlp(%(echo "ERROR: [youtube] 9rPbKNMjuzI: Video unavailable" >&2; exit 1))
    _out, errors, status = run_script("https://youtu.be/9rPbKNMjuzI", UPLOAD, "secret")
    assert_not status.success?
    assert_match(/Video unavailable/, errors)
    assert_includes curl_calls.last, "error=[youtube] 9rPbKNMjuzI: Video unavailable"
  end

  test "a video skipped by the duration filter is reported, not uploaded" do
    ytdlp("exit 0")
    _out, _errors, status = run_script("https://youtu.be/9rPbKNMjuzI", UPLOAD, "secret")
    assert_not status.success?
    assert_includes curl_calls.last, "error=Only videos up to 30 minutes, excluding live streams"
  end

  test "refuses an upload link that is not a Fretwork import" do
    _out, errors, status = run_script("https://youtu.be/9rPbKNMjuzI", "https://evil.test/steal", "secret")
    assert_not status.success?
    assert_match(/invalid upload link/, errors)
    assert_not File.exist?(File.join(@home, "curl.log"))
  end

  test "uses an installed Deno for YouTube's JavaScript challenges" do
    recording_ytdlp
    run_script("https://youtu.be/9rPbKNMjuzI", UPLOAD, "secret")
    assert_equal [ "--js-runtimes", "deno" ], ytdlp_args.each_cons(2).find { |flag, _| flag == "--js-runtimes" }
    assert_not File.exist?(cache("deno"))
  end

  test "without Deno, downloads it once into the cache after checking its checksum" do
    File.delete(File.join(@bin, "deno"))
    recording_ytdlp
    _out, errors, _status = run_script("https://youtu.be/9rPbKNMjuzI", UPLOAD, "secret")
    assert File.executable?(cache("deno")), errors
    assert_includes ytdlp_args, "deno:#{cache("deno")}"
    zip = RUBY_PLATFORM.start_with?("arm64") ? "deno-aarch64-apple-darwin.zip" : "deno-x86_64-apple-darwin.zip"
    assert_includes curl_calls.flatten, "https://github.com/denoland/deno/releases/latest/download/#{zip}"
    File.delete(File.join(@home, "curl.log"))
    run_script("https://youtu.be/9rPbKNMjuzI", UPLOAD, "secret")
    assert(curl_calls.flatten.none? { |arg| arg.include?("denoland") }, "Deno is downloaded once")
  end

  test "a Deno download with a wrong checksum is not installed" do
    File.delete(File.join(@bin, "deno"))
    recording_ytdlp
    _out, errors, status = run_script("https://youtu.be/9rPbKNMjuzI", UPLOAD, "secret", env: { "BAD_SUM" => "0" * 64 })
    assert_not status.success?
    assert_match(/Deno checksum mismatch/, errors)
    assert_not File.exist?(cache("deno"))
    assert_not File.exist?(File.join(@home, "ytdlp.log"))
  end
end
