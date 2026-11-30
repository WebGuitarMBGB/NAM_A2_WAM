# Shares of a project, managed by its owner. A project is shared with an
# existing account, found by email, with a role (viewer by default) that the
# owner can change later; the member gets an email about it and can leave.
# See docs/PROJECT_SHARING.md.
class Api::Projects::SharesController < Api::BaseController
  include ProjectAccess

  def index
    render json: owned_project.shares.includes(:user).order(:created_at).map { |share| ProjectJson.share(share) }
  end

  def create
    email = json_body["email"].to_s.strip.downcase
    user = User.find_by(email:)
    return render json: { error: "No account uses #{email.presence || 'this email'}" }, status: :unprocessable_content unless user

    share = owned_project.shares.create!(user:, role: json_body.fetch("role", "viewer"))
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
end
