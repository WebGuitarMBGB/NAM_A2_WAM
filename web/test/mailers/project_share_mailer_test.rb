require "test_helper"

class ProjectShareMailerTest < ActionMailer::TestCase
  test "tells the viewer who shared which project, with a link that opens it" do
    share = project_shares(:bob_jam_with_alice)
    mail = ProjectShareMailer.with(share:).shared
    assert_equal [ "alice@example.com" ], mail.to
    assert_equal "Bob Durand shared “Bob jam” with you", mail.subject
    [ mail.text_part, mail.html_part ].each do |part|
      assert_includes part.body.to_s, "http://example.com/rack/?project=#{share.project_id}"
      assert_includes part.body.to_s, "Nobody else hears your mix."
    end
  end

  test "tells a contributor and an editor what their role lets them change" do
    share = project_shares(:bob_jam_with_alice)
    share.update!(role: "contributor")
    assert_includes ProjectShareMailer.with(share:).shared.text_part.body.to_s, "You can change the tracks you add, not the others."
    share.update!(role: "editor")
    assert_includes ProjectShareMailer.with(share:).shared.html_part.body.to_s, "add tracks and change every track"
  end

  test "invites an email with no account, with the link and how to sign in" do
    invitation = projects(:bob_jam).invitations.create!(email: "carol@example.com", role: "editor")
    mail = ProjectShareMailer.with(invitation:).invited
    assert_equal [ "carol@example.com" ], mail.to
    assert_equal "Bob Durand invited you to “Bob jam” on Fretwork", mail.subject
    [ mail.text_part, mail.html_part ].each do |part|
      assert_includes part.body.to_s, "http://example.com/rack/?project=#{invitation.project_id}"
      assert_includes part.body.to_s, "add tracks and change every track"
      assert_includes part.body.to_s, "sign in with carol@example.com"
    end
  end
end
