# PATCH /api/profile { firstName, lastName } — the signed-in user's name,
# answered with the same payload as /api/me.
class Api::ProfilesController < Api::BaseController
  def update
    current_user.update!(first_name: json_body.fetch("firstName", current_user.first_name).to_s,
      last_name: json_body.fetch("lastName", current_user.last_name).to_s)
    render json: account_payload
  end
end
