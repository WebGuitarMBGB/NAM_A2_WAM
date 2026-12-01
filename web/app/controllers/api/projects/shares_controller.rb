# Shares of a project, managed by its owner. A project is shared by email with
# a role (viewer by default) that the owner can change later. An email with an
# account gets a share at once; an email without one gets an invitation that
# becomes a share when the account is created. Either way an email goes out,
# and a member can leave. See docs/PROJECT_SHARING.md.
class Api::Projects::SharesController < Api::BaseController
  include ProjectAccess

  # Each share or invitation sends an email: keep it from being a mail relay.
  rate_limit to: 30, within: 1.hour, only: :create, by: -> { current_user&.id },
    with: -> { render json: { error: "Too many invitations. Try again later." }, status: :too_many_requests }

  def index
    render json: owned_project.shares.includes(:user).order(:created_at).map { |share| ProjectJson.share(share) } +
      owned_project.invitations.order(:created_at).map { |invitation| ProjectJson.invitation(invitation) }
  end

  def create
    email = json_body["email"].to_s.strip.downcase
    role = json_body.fetch("role", "viewer")
    user = User.find_by(email:)
    return invite(email, role) unless user

    share = owned_project.shares.create!(user:, role:)
    ProjectShareMailer.with(share:).shared.deliver_later
    render json: ProjectJson.share(share), status: :created
  end

  # PATCH /api/projects/:project_id/shares/:id { role }
  def update
    share = owned_project.shares.find(params[:id])
    share.update!(role: json_body.fetch("role") { raise ActionController::ParameterMissing, :role })
    render json: ProjectJson.share(share)
  end

  def destroy
    owned_project.shares.find(params[:id]).destroy!
    head :no_content
  end

  # DELETE /api/projects/:project_id/shares/mine: the viewer's own access.
  def leave
    visible_project.shares.find_by!(user: current_user).destroy!
    head :no_content
  end

  private
    def invite(email, role)
      invitation = owned_project.invitations.create!(email:, role:)
      ProjectShareMailer.with(invitation:).invited.deliver_later
      render json: ProjectJson.invitation(invitation), status: :created
    end
end
