class Project < ApplicationRecord
  belongs_to :user
  belongs_to :active_separation, class_name: "Separation", optional: true
  has_many :separations, dependent: :destroy
  has_many :tracks, -> { order(:position, :id) }, dependent: :destroy, inverse_of: :project
  has_many :shares, class_name: "ProjectShare", dependent: :delete_all
  has_many :shared_with, through: :shares, source: :user
  has_many :invitations, class_name: "ProjectInvitation", dependent: :delete_all
  has_one :tablature, class_name: "ProjectTablature", dependent: :destroy

  normalizes :name, with: ->(name) { name.squish }
  validates :name, presence: true, length: { maximum: 120 }
  validates :time_signature, inclusion: { in: %w[2/4 3/4 4/4 5/4 6/8 7/8] }
  validates :bpm, numericality: { only_integer: true, in: 30..300 }
  BPM_SOURCES = %w[default estimated user].freeze
  validates :bpm_source, inclusion: { in: BPM_SOURCES }
  CONTRIBUTIONS_VISIBILITIES = %w[everyone owner].freeze
  validates :contributions_visibility, inclusion: { in: CONTRIBUTIONS_VISIBILITIES }

  # Projects a user can open: their own and those shared with them.
  scope :visible_to, ->(user) {
    where(user:).or(where(id: ProjectShare.where(user:).select(:project_id)))
  }

  def owned_by?(user)
    user_id == user&.id
  end

  def permissions_for(user) = ProjectPermissions.new(self, user)

  # A project the user may add tracks to (owned, or shared with a role that
  # adds tracks); nil when there is none with this id.
  def self.accepting_tracks_from(user, id)
    project = visible_to(user).find_by(id:)
    project if project&.permissions_for(user)&.add_tracks?
  end
end
