require "test_helper"

class ProjectInvitationTest < ActiveSupport::TestCase
  test "invites an email with no account once per project, with a role" do
    project = projects(:alice_song)
    invitation = project.invitations.create!(email: " Carol@Example.com ")
    assert_equal "carol@example.com", invitation.email
    assert_equal "viewer", invitation.role
    assert_not project.invitations.new(email: "carol@example.com").valid?
    assert projects(:bob_jam).invitations.new(email: "carol@example.com").valid?
    assert_not project.invitations.new(email: "dave@example.com", role: "owner").valid?
    assert_not project.invitations.new(email: "bob@example.com").valid?
  end

  test "creating the account turns its invitations into shares with their role" do
    projects(:alice_song).invitations.create!(email: "carol@example.com", role: "contributor")
    projects(:bob_jam).invitations.create!(email: "carol@example.com")
    projects(:bob_jam).invitations.create!(email: "dave@example.com")

    carol = User.create!(email: "carol@example.com", first_name: "Carol", last_name: "Petit")

    assert_equal({ "Alice song" => "contributor", "Bob jam" => "viewer" },
      carol.project_shares.includes(:project).to_h { |share| [ share.project.name, share.role ] })
    assert_equal [ "dave@example.com" ], ProjectInvitation.pluck(:email)
    assert_equal 2, Project.visible_to(carol).where.not(user: carol).count
  end

  test "deleting the project deletes its invitations" do
    projects(:alice_song).invitations.create!(email: "carol@example.com")
    assert_difference -> { ProjectInvitation.count }, -1 do
      projects(:alice_song).destroy!
    end
  end
end
