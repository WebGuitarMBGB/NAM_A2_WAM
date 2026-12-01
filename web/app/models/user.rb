class User < ApplicationRecord
  # Amp variant and automatic level are not preferences: they belong to the rack state (presets, drafts).
  PREFERENCE_KEYS = %w[lastPresetId playAlong songPresets].freeze
  # Play along (Tone): the last backing track (bundled, or one of the user's) and its settings, as numbers in their player ranges.
  PLAY_ALONG_TRACK_FORMAT = /\A(?:bt-[0-9a-f]{16}|upload-[1-9][0-9]*)\z/
  PLAY_ALONG_RANGES = { "rate" => 0.7..1.3, "volumeDb" => -60..6, "mix" => 0..1, "guitarPan" => -1..1 }.freeze
  PLAY_ALONG_FLAGS = %w[muted normalized autoNormalize expanded].freeze
  PLAY_ALONG_VIEWS = %w[library track].freeze
  # The preset the rack reopens: an account preset id, a Factory one, or none.
  LAST_PRESET_FORMAT = /\Afactory:[a-z0-9-]{1,64}\z/
  # Song presets (Play): the preset each library track plays through, the most recent choices kept.
  SONG_PRESETS_MAX = 500

  has_many :audio_imports, dependent: :destroy
  has_many :backing_tracks, dependent: :destroy
  has_many :sessions, dependent: :destroy
  has_many :presets, dependent: :destroy
  has_many :favorites, dependent: :destroy
  has_many :projects, dependent: :destroy
  has_many :project_shares, dependent: :delete_all
  has_many :track_mixes, dependent: :delete_all
  # Tracks added to other people's projects stay there, owned by the project
  # owner who hosts them (docs/PROJECT_SHARING.md).
  before_destroy :hand_over_contributed_tracks, prepend: true
  # Shares the owner sent to this email before the account existed.
  after_create { ProjectInvitation.accept_for(self) }

  NAME_MAX = 50

  normalizes :email, with: ->(email) { email.strip.downcase }
  normalizes :first_name, :last_name, with: ->(value) { value.squish }

  validates :email, presence: true, uniqueness: true, length: { maximum: 254 },
    format: { with: URI::MailTo::EMAIL_REGEXP }
  validates :first_name, :last_name, presence: true, length: { maximum: NAME_MAX }

  def display_name
    "#{first_name} #{last_name}"
  end

  # Payload injected in the rack page and returned by /api/me.
  # admin shows the Admin entry in the rack navigation.
  def account_json
    { id:, email:, name: display_name, firstName: first_name, lastName: last_name, preferences:, admin: admin? }
  end

  # Whitelisted, type-checked preference values; unknown keys are ignored.
  def self.sanitize_preferences(values)
    values = values.to_h.stringify_keys.slice(*PREFERENCE_KEYS)
    values.delete("lastPresetId") unless valid_last_preset_id?(values.fetch("lastPresetId", false))
    if values.key?("playAlong")
      play_along = sanitize_play_along(values["playAlong"])
      play_along ? values["playAlong"] = play_along : values.delete("playAlong")
    end
    if values.key?("songPresets")
      song_presets = sanitize_song_presets(values["songPresets"])
      song_presets ? values["songPresets"] = song_presets : values.delete("songPresets")
    end
    values
  end

  # Known keys with valid values only; nil when it is not an object.
  def self.sanitize_play_along(value)
    return unless value.is_a?(Hash)
    value = value.stringify_keys
    result = {}
    result["trackId"] = value["trackId"] if value["trackId"].nil? || value["trackId"].to_s.match?(PLAY_ALONG_TRACK_FORMAT)
    PLAY_ALONG_RANGES.each { |key, range| result[key] = value[key] if value[key].is_a?(Numeric) && range.cover?(value[key]) }
    PLAY_ALONG_FLAGS.each { |key| result[key] = value[key] if [ true, false ].include?(value[key]) }
    result["view"] = value["view"] if PLAY_ALONG_VIEWS.include?(value["view"])
    loop = value["loop"]
    if loop.is_a?(Hash)
      loop = loop.stringify_keys
      seconds = %w[startSeconds endSeconds].all? { |key| loop[key].is_a?(Numeric) && loop[key] >= 0 && loop[key] < 86_400 }
      result["loop"] = loop.slice("enabled", "startSeconds", "endSeconds") if seconds && [ true, false ].include?(loop["enabled"])
    end
    result
  end

  # {track id => preset id} with valid ids only (the last SONG_PRESETS_MAX); nil when it is not an object.
  def self.sanitize_song_presets(value)
    return unless value.is_a?(Hash)
    value.to_h.stringify_keys
      .select { |track_id, preset_id| track_id.match?(PLAY_ALONG_TRACK_FORMAT) && !preset_id.nil? && valid_last_preset_id?(preset_id) }
      .to_a.last(SONG_PRESETS_MAX).to_h
  end

  def self.valid_last_preset_id?(value)
    value.nil? || (value.is_a?(Integer) && value.positive?) || (value.is_a?(String) && value.match?(LAST_PRESET_FORMAT))
  end

  private
    def hand_over_contributed_tracks
      Track.where(creator_id: id).where.not(project_id: projects.select(:id))
        .update_all("creator_id = (SELECT user_id FROM projects WHERE projects.id = tracks.project_id)")
    end
end
