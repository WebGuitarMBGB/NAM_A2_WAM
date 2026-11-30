# A member's own mix of a track they cannot edit. A nil column keeps the
# track's shared value; a set one overrides it for this member only.
class TrackMix < ApplicationRecord
  ATTRIBUTES = %w[volume pan mute solo].freeze

  belongs_to :track
  belongs_to :user

  validates :track_id, uniqueness: { scope: :user_id }
  validates :volume, numericality: { only_integer: true, in: 0..100 }, allow_nil: true
  validates :pan, numericality: { only_integer: true, in: -100..100 }, allow_nil: true

  # The track's values with this mix applied.
  def apply_to(values) = values.merge(attributes.slice(*ATTRIBUTES).compact.transform_keys(&:to_sym))
end
