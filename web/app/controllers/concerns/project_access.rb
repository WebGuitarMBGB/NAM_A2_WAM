# Finds the project of a request and checks the user's role in it
# (docs/PROJECT_SHARING.md). Members get 403 on what their role does not
# allow; others, and tracks hidden from the member, get 404.
module ProjectAccess
  extend ActiveSupport::Concern

  included do
    rescue_from NotAllowed, with: ->(error) { render json: { error: error.message }, status: :forbidden }
  end

  class NotAllowed < StandardError; end

  private
    def project_id = params[:project_id]

    def visible_project
      @visible_project ||= Project.visible_to(current_user).find(project_id)
    end

    def permissions
      @permissions ||= visible_project.permissions_for(current_user)
    end

    # Project settings, sharing, separation and export.
    def owned_project
      permissions.owner? ? visible_project : raise(NotAllowed, "Only the project owner can do this")
    end

    def require_permission!(check, message)
      raise NotAllowed, message unless permissions.public_send(check)

      visible_project
    end

    # A track the user sees; hidden tracks are not found.
    def visible_track(id)
      permissions.visible_tracks.find(id)
    end

    # A track the user sees and may edit.
    def editable_track(id)
      track = visible_track(id)
      raise NotAllowed, "You can only change the tracks you added to this project" unless permissions.edit_track?(track)

      track
    end
end
