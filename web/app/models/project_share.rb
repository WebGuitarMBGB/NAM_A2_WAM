# Access to a project for another user, with a role:
#   viewer      listens (with their own mix)
#   contributor adds tracks and edits only the tracks they added
#   editor      edits every track
# Project settings, sharing and separation stay with the owner.
# See docs/PROJECT_SHARING.md.
class ProjectShare < ApplicationRecord
  ROLES = %w[viewer contributor editor].freeze

  belongs_to :project
  belongs_to :user

  validates :role, inclusion: { in: ROLES }
  validates :user_id, uniqueness: { scope: :project_id, message: "already has access to this project" }
  validate :not_the_owner
  # A member who leaves takes their own mix with them.
  after_destroy { TrackMix.where(user_id:, track_id: project.tracks.select(:id)).delete_all }

  private
    def not_the_owner
      errors.add(:base, "You own this project: share it with someone else") if project && project.user_id == user_id
    end
end
