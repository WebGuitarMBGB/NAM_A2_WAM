# Pending invitations of a project (emails with no account yet), managed by
# its owner: change the role or cancel. See docs/PROJECT_SHARING.md.
class Api::Projects::InvitationsController < Api::BaseController
  include ProjectAccess

  # PATCH /api/projects/:project_id/invitations/:id { role }
  def update
    invitation = owned_project.invitations.find(params[:id])
    invitation.update!(role: json_body.fetch("role") { raise ActionController::ParameterMissing, :role })
    render json: ProjectJson.invitation(invitation)
  end

  def destroy
    owned_project.invitations.find(params[:id]).destroy!
    head :no_content
  end
end
