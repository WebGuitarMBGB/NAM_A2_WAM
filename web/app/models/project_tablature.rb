class ProjectTablature < ApplicationRecord
  MAX_FILE_BYTES = 10.megabytes
  ALLOWED_EXTENSIONS = %w[.gp .gp3 .gp4 .gp5 .gp6 .gp7 .gp8 .gpx].freeze

  belongs_to :project
  has_one_attached :file

  validates :file_name, presence: true, length: { maximum: 255 }
  validates :sha256, presence: true, format: { with: /\A[0-9a-f]{64}\z/i }
  validates :bar_count, numericality: { only_integer: true, greater_than_or_equal_to: 0 }
  validate :validate_extension
  validate :validate_file_attachment

  def synced?
    alignment_json.is_a?(Hash) && alignment_json["syncPoints"].is_a?(Array) && alignment_json["syncPoints"].any?
  end

  private
    def validate_extension
      ext = File.extname(file_name.to_s).downcase
      errors.add(:file_name, "must be a Guitar Pro file") unless ALLOWED_EXTENSIONS.include?(ext)
    end

    def validate_file_attachment
      unless file.attached?
        errors.add(:file, "must be attached")
        return
      end
      if file.blob.byte_size > MAX_FILE_BYTES
        errors.add(:file, "exceeds the 10 MiB tablature limit")
      end
    end
end
