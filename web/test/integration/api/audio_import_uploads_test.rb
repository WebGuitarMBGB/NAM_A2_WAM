require "test_helper"
# The user's local script uploads the YouTube audio of a waiting import with
# its single-use token (no session, no CSRF).
class Api::AudioImportUploadsTest < ActionDispatch::IntegrationTest
  setup do
    @record = users(:alice).audio_imports.create!(url: "https://www.youtube.com/watch?v=9rPbKNMjuzI", destination: { "target" => "play" })
  end

  def upload(record = @record, token: record.upload_token, file: file_fixture("studio-mix.mp3"), **params)
    post api_audio_import_upload_path(record), params: { audio: (fixture_file_upload(file) if file), **params }.compact,
      headers: { "Authorization" => "Bearer #{token}" }
  end

  test "a waiting import gets a token, shown to its owner only while waiting" do
    assert_equal "waiting", @record.state
    assert_match(/\A\w{24}\z/, @record.upload_token)
    assert_equal @record.upload_token, @record.snapshot[:uploadToken]
    @record.update!(state: "cancelled")
    assert_nil @record.snapshot[:uploadToken]
  end

  test "the uploaded audio becomes a Play backing track with the server's provenance, and the token works once" do
    with_forgery_protection do
      assert_difference("BackingTrack.count", 1) { upload(title: "  My   song ", videoId: "forgedvideo") }
    end
    assert_response :created
    track = users(:alice).backing_tracks.last
    assert_equal [ "youtube", "My song", "9rPbKNMjuzI", "https://www.youtube.com/watch?v=9rPbKNMjuzI" ], [ track.source, track.name, *track.import_metadata.values_at("videoId", "url") ]
    assert_in_delta 0.13, track.duration, 0.05
    assert_equal [ "audio/mpeg", "youtube-9rPbKNMjuzI.mp3" ], [ track.audio.content_type, track.audio.filename.to_s ]
    assert_equal "ready", @record.reload.state
    assert_nil @record.upload_token
    token = @record.upload_token_before_last_save
    assert_no_difference("BackingTrack.count") { upload(token:) }
    assert_response :not_found
  end

  test "Studio destination creates a project original" do
    record = users(:alice).audio_imports.create!(url: "https://www.youtube.com/watch?v=9rPbKNMjuzI", destination: { "name" => "Jam" })
    assert_difference("Project.count", 1) { upload(record, title: "Clip") }
    assert_response :created
    assert_equal "Jam", Project.find(record.reload.project_id).name
  end

  test "a wrong, missing or other import's token is refused without touching the import" do
    other = users(:bob).audio_imports.create!(url: "https://www.youtube.com/watch?v=9rPbKNMjuzI")
    [ "wrong", "", other.upload_token ].each do |token|
      assert_no_difference("BackingTrack.count") { upload(token:) }
      assert_response :not_found
    end
    assert_equal "waiting", @record.reload.state
  end

  test "expired or cancelled imports refuse the upload" do
    @record.update_columns(created_at: 21.minutes.ago)
    upload;assert_response :not_found
    record = users(:alice).audio_imports.create!(url: "https://www.youtube.com/watch?v=9rPbKNMjuzI", state: "cancelled")
    upload(record);assert_response :gone
    assert_equal "Import cancelled in Fretwork", response.parsed_body["error"]
  end

  test "the script's start signal moves the import to fetching, once: a second run of the command is refused" do
    upload(file: nil, started: "1")
    assert_response :no_content
    assert_equal [ "fetching", "Downloading on your Mac…" ], @record.reload.values_at(:state, :message)
    assert_nil @record.snapshot[:uploadToken], "the dialog hides the command"
    upload(file: nil, started: "1")
    assert_response :conflict
    assert_match(/already running/, response.parsed_body["error"])
    assert_equal "fetching", @record.reload.state
  end

  test "a fetching import accepts the upload of the running script" do
    upload(file: nil, started: "1")
    assert_difference("BackingTrack.count", 1) { upload(title: "Clip") }
    assert_response :created
    assert_equal "ready", @record.reload.state
  end

  test "cancelling while the script fetches refuses its upload" do
    upload(file: nil, started: "1")
    @record.update!(state: "cancelled")
    assert_no_difference("BackingTrack.count") { upload }
    assert_response :gone
  end

  test "the start signal is refused with a wrong token, or once the link expired" do
    upload(file: nil, started: "1", token: "wrong");assert_response :not_found
    assert_equal "waiting", @record.reload.state
    @record.update_columns(created_at: 21.minutes.ago)
    upload(file: nil, started: "1");assert_response :not_found
    assert_equal "waiting", @record.reload.state
  end

  test "a file that is not audio, or no file, fails the import" do
    upload(file: file_fixture("studio-mix.README.md"))
    assert_response :unprocessable_content
    assert_equal [ "error", "Unsupported audio file" ], @record.reload.values_at(:state, :message)
    record = users(:alice).audio_imports.create!(url: "https://www.youtube.com/watch?v=9rPbKNMjuzI")
    upload(record, file: nil);assert_response :unprocessable_content
    assert_equal "No audio received", record.reload.message
  end

  test "the script reports why it could not fetch the video" do
    upload(file: nil, error: "Video unavailable.\nThis video is private")
    assert_response :no_content
    assert_equal [ "error", "YouTube: Video unavailable. This video is private" ], @record.reload.values_at(:state, :message)
  end

  test "quota failures leave no blob and report the error" do
    storage = BackingTrack.method(:storage_bytes)
    BackingTrack.define_singleton_method(:storage_bytes) { |*| Separation::USER_QUOTA }
    assert_no_difference("ActiveStorage::Blob.count") { upload }
    assert_response :unprocessable_content
    assert_match(/quota/, response.parsed_body["error"])
  ensure
    BackingTrack.define_singleton_method(:storage_bytes, storage)
  end
end
