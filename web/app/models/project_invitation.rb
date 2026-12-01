# A share with someone who has no account yet, by email and with a role.
# When an account is created with that email, the invitation becomes a
# ProjectShare with the same role. See docs/PROJECT_SHARING.md.
class ProjectInvitation < ApplicationRecord
  belongs_to :project

  normalizes :email, with: ->(email) { email.strip.downcase }
  validates :email, presence: true, length: { maximum: 254 }, format: { with: URI::MailTo::EMAIL_REGEXP }
  validates :email, uniqueness: { scope: :project_id, message: "is already invited to this project" }
  validates :role, inclusion: { in: ProjectShare::ROLES }
  validate :no_account_yet

  # Turns the invitations sent to a new account's email into shares.
  def self.accept_for(user)
    where(email: user.email).includes(:project).find_each do |invitation|
      transaction do
        invitation.project.shares.find_or_create_by!(user:) { |share| share.role = invitation.role } unless invitation.project.owned_by?(user)
        invitation.destroy!
      end
    end
  end

  private
    # An existing account is shared with directly, not invited.
    def no_account_yet
      errors.add(:email, "already has an account: share the project with it") if User.exists?(email:)
    end
end
