require "open3"

# The user's local script (public/youtube-import.sh) uploads the YouTube audio
# of a waiting AudioImport here, or reports why it could not fetch it. No
# session: the import's single-use upload token is the only credential.
class Api::AudioImportUploadsController < ActionController::API
  # ffprobe format names the browsers decode, and the type stored with the blob.
  FORMATS = { "mov,mp4,m4a,3gp,3g2,mj2" => [ "audio/mp4", "m4a" ], "matroska,webm" => [ "audio/webm", "webm" ], "mp3" => [ "audio/mpeg", "mp3" ] }.freeze

  def create
    record = claim or return render(json: { error: "Upload link expired or already used; start the import again in Fretwork" }, status: :not_found)
    if params[:error].present?
      mark_error(record, "YouTube: #{params[:error].to_s.squish.truncate(200)}")
      return head(:no_content)
    end
    audio = params[:audio]
    return fail!(record, "No audio received") unless audio.respond_to?(:path)
    return fail!(record, "Audio exceeds 100 MB") unless audio.size.between?(1, AudioImport::MAX_BYTES)
    content_type, extension, duration = probe(audio.path)
    return fail!(record, "Unsupported audio file") unless content_type
    return fail!(record, "Only videos up to 30 minutes") unless duration.between?(0.01, AudioImport::MAX_DURATION + 2)
    metadata = { "kind" => "youtube", "url" => record.url, "videoId" => record.video_id, "title" => params[:title].to_s.squish.truncate(120).presence,
      "duration" => duration, "importedAt" => Time.current.iso8601 }.compact
    AudioImportPublisher.new(record).publish(audio.path, metadata, filename: "youtube-#{record.video_id}.#{extension}", content_type:)
    record.reload
    if record.state == "ready"
      render json: { state: record.state, message: record.message }, status: :created
    else
      render json: { error: record.message }, status: :unprocessable_content
    end
  end

  private
    # The waiting import of this token, moved to "converting" so the token
    # works once. nil when unknown, expired, cancelled or already used.
    def claim
      token = ActionController::HttpAuthentication::Token.token_and_options(request)&.first.to_s
      return if token.blank?
      record = AudioImport.find_by(id: params[:audio_import_id], state: "waiting")
      return unless record&.upload_token && ActiveSupport::SecurityUtils.secure_compare(record.upload_token, token)
      return unless record.created_at > AudioImport::UPLOAD_WINDOW.ago
      claimed = AudioImport.where(id: record.id, state: "waiting", upload_token: record.upload_token)
        .update_all(state: "converting", upload_token: nil, message: "Checking audio…", heartbeat_at: Time.current, updated_at: Time.current)
      record.reload if claimed == 1
    end

    def mark_error(record, message)
      AudioImport.where(id: record.id, state: AudioImport::ACTIVE).update_all(state: "error", message:, progress: nil, updated_at: Time.current)
    end

    def fail!(record, message)
      mark_error(record, message)
      render json: { error: message }, status: :unprocessable_content
    end

    # [content type, extension, duration] of an audio file, or nil.
    def probe(path)
      output, _errors, status = Open3.capture3("ffprobe", "-v", "error", "-show_entries", "format=format_name,duration:stream=codec_type", "-of", "json", path)
      return unless status.success?
      data = JSON.parse(output)
      type = FORMATS[data.dig("format", "format_name")]
      return unless type && data.fetch("streams", []).any? { |stream| stream["codec_type"] == "audio" }
      [ *type, data.dig("format", "duration").to_f ]
    rescue JSON::ParserError, SystemCallError
      nil
    end
end
