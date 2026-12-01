# A YouTube import: "waiting" for the user's local script (public/youtube-import.sh),
# "fetching" once the script has said it started (it downloads on the user's Mac),
# then "converting" while the server checks and publishes the uploaded audio
# (AudioImportPublisher). The script authenticates with the single-use upload_token.
class AudioImport < ApplicationRecord
  ACTIVE = %w[waiting fetching converting].freeze
  TERMINAL = %w[ready error cancelled].freeze
  MAX_BYTES = 100.megabytes
  MAX_DURATION = 1800
  belongs_to :user
  has_secure_token :upload_token
  attribute :state, :string, default: "waiting"
  validates :state, inclusion: {in: ACTIVE + TERMINAL}
  # How long the script has to upload once the import is created.
  UPLOAD_WINDOW = 20.minutes
  def self.expire_stale!
    where(state:ACTIVE).where("updated_at < ?",UPLOAD_WINDOW.ago).update_all(state:"error",message:"Import interrupted; start again",updated_at:Time.current)
  end
  def self.youtube_url(value)
    uri = URI.parse(value.to_s)
    raise ArgumentError, "Choose a YouTube HTTPS video URL" unless uri.scheme == "https" && uri.userinfo.nil? && uri.port == 443
    id = if uri.host == "youtu.be"
      uri.path.delete_prefix("/")
    elsif %w[youtube.com www.youtube.com m.youtube.com music.youtube.com].include?(uri.host)
      uri.path == "/watch" ? URI.decode_www_form(uri.query.to_s).to_h["v"] : uri.path.match(%r{\A/(?:shorts|embed)/([\w-]{11})/?\z})&.captures&.first
    end
    raise ArgumentError, "Choose a single YouTube video" unless id&.match?(/\A[\w-]{11}\z/)
    "https://www.youtube.com/watch?v=#{id}"
  rescue URI::InvalidURIError
    raise ArgumentError, "Invalid YouTube URL"
  end
  def video_id = URI.decode_www_form(URI.parse(url).query.to_s).to_h["v"]
  def snapshot
    {id:,url:,uploadToken:(upload_token if state=="waiting"),state:,progress:,message:,metadata:,projectId:project_id,sourceTrackId:metadata["sourceTrackId"],backingTrackId:metadata["backingTrackId"]&.then { |id| "upload-#{id}" },target:destination["target"]}
  end
end
