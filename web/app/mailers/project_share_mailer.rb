class ProjectShareMailer < ApplicationMailer
  ACCESS = {
    "viewer" => "You can open this project in Fretwork, play it and try your own mix. Nobody else hears your mix.",
    "contributor" => "You can open this project in Fretwork, play it and add your own tracks. You can change the tracks you add, not the others.",
    "editor" => "You can open this project in Fretwork, play it, add tracks and change every track."
  }.freeze

  # Tells someone a project was shared with them; the link opens it in the rack.
  def shared
    share = params[:share]
    @project = share.project
    @owner = @project.user.display_name
    @access = ACCESS.fetch(share.role)
    @url = rack_url(trailing_slash: true, project: @project.id)
    mail to: share.user.email, subject: "#{@owner} shared “#{@project.name}” with you"
  end
end
