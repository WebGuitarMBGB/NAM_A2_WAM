# Preview at /rails/mailers/project_share_mailer in development. The share is
# built in memory, so the preview needs no records and saves nothing.
class ProjectShareMailerPreview < ActionMailer::Preview
  def shared
    owner = User.new(email: "bob@example.com")
    project = Project.new(id: 1, name: "Bob jam", user: owner)
    share = ProjectShare.new(project:, user: User.new(email: "alice@example.com"))
    ProjectShareMailer.with(share:).shared
  end
end
