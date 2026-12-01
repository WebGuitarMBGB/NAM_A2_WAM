require "test_helper"

class Api::ProjectSharesTest < ActionDispatch::IntegrationTest
  test "the owner shares a project with an existing account and revokes it" do
    sign_in_as users(:alice)
    project = projects(:alice_song)

    assert_enqueued_email_with ProjectShareMailer, :shared, params: ->(params) { params[:share].user == users(:bob) } do
      post api_project_shares_path(project), params: { email: " BOB@example.com " }, as: :json
    end
    assert_response :created
    assert_equal "bob@example.com", response.parsed_body["email"]
    share_id = response.parsed_body["id"]

    get api_project_shares_path(project)
    assert_equal [ "bob@example.com" ], response.parsed_body.map { |share| share["email"] }

    assert_no_enqueued_emails { post api_project_shares_path(project), params: { email: "bob@example.com" }, as: :json }
    assert_response :unprocessable_content
    assert_equal "User already has access to this project", response.parsed_body["error"]

    delete api_project_share_path(project, share_id), as: :json
    assert_response :no_content
    assert_not ProjectShare.exists?(share_id)
  end

  test "the owner cannot share with themselves" do
    sign_in_as users(:alice)
    post api_project_shares_path(projects(:alice_song)), params: { email: "alice@example.com" }, as: :json
    assert_response :unprocessable_content
    assert_equal "You own this project: share it with someone else", response.parsed_body["error"]
  end

  test "an email with no account gets an invitation, listed as pending" do
    sign_in_as users(:alice)
    project = projects(:alice_song)

    assert_enqueued_email_with ProjectShareMailer, :invited, params: ->(params) { params[:invitation].email == "carol@example.com" } do
      post api_project_shares_path(project), params: { email: " Carol@Example.com ", role: "contributor" }, as: :json
    end
    assert_response :created
    assert_equal({ "email" => "carol@example.com", "role" => "contributor", "pending" => true }, response.parsed_body.except("id"))

    get api_project_shares_path(project)
    assert_equal [ [ "carol@example.com", true ] ], response.parsed_body.map { |entry| [ entry["email"], entry["pending"] ] }
    get api_project_path(project)
    assert_equal [ "carol@example.com" ], response.parsed_body["invitations"].map { |entry| entry["email"] }

    assert_no_enqueued_emails { post api_project_shares_path(project), params: { email: "carol@example.com" }, as: :json }
    assert_response :unprocessable_content
    assert_equal "Email is already invited to this project", response.parsed_body["error"]

    post api_project_shares_path(project), params: { email: "not an email" }, as: :json
    assert_response :unprocessable_content
  end

  test "the owner changes the role of an invitation or cancels it" do
    project = projects(:alice_song)
    invitation = project.invitations.create!(email: "carol@example.com")
    sign_in_as users(:alice)

    patch api_project_invitation_path(project, invitation), params: { role: "editor" }, as: :json
    assert_response :success
    assert_equal "editor", invitation.reload.role
    patch api_project_invitation_path(project, invitation), params: { role: "owner" }, as: :json
    assert_response :unprocessable_content

    delete api_project_invitation_path(project, invitation), as: :json
    assert_response :no_content
    assert_not ProjectInvitation.exists?(invitation.id)
  end

  test "only the owner manages the invitations" do
    project = projects(:bob_jam)
    invitation = project.invitations.create!(email: "carol@example.com")
    sign_in_as users(:alice) # a viewer of Bob's project
    patch api_project_invitation_path(project, invitation), params: { role: "editor" }, as: :json
    assert_response :forbidden
    delete api_project_invitation_path(project, invitation), as: :json
    assert_response :forbidden
    post api_project_shares_path(project), params: { email: "dave@example.com" }, as: :json
    assert_response :forbidden
    assert_equal [ "carol@example.com" ], project.invitations.pluck(:email)
  end

  test "a shared viewer cannot manage the shares" do
    sign_in_as users(:alice)
    project = projects(:bob_jam)
    get api_project_shares_path(project)
    assert_response :forbidden
    delete api_project_share_path(project, project_shares(:bob_jam_with_alice)), as: :json
    assert_response :forbidden
    assert ProjectShare.exists?(project_shares(:bob_jam_with_alice).id)
  end

  test "a shared viewer leaves the project; the owner has nothing to leave" do
    sign_in_as users(:alice)
    project = projects(:bob_jam)
    share = project_shares(:bob_jam_with_alice)
    delete mine_api_project_shares_path(project), as: :json
    assert_response :no_content
    assert_not ProjectShare.exists?(share.id)
    get api_project_path(project)
    assert_response :not_found

    delete mine_api_project_shares_path(projects(:alice_song)), as: :json
    assert_response :not_found
  end

  test "the owner shares with a role and changes it later" do
    sign_in_as users(:alice)
    project = projects(:alice_song)
    post api_project_shares_path(project), params: { email: "bob@example.com", role: "contributor" }, as: :json
    assert_response :created
    assert_equal "contributor", response.parsed_body["role"]
    share_id = response.parsed_body["id"]

    patch api_project_share_path(project, share_id), params: { role: "editor" }, as: :json
    assert_response :success
    assert_equal "editor", ProjectShare.find(share_id).role
    patch api_project_share_path(project, share_id), params: { role: "owner" }, as: :json
    assert_response :unprocessable_content
    patch api_project_share_path(project, share_id), params: {}, as: :json
    assert_response :bad_request

    get api_project_shares_path(project)
    assert_equal [ "editor" ], response.parsed_body.map { |share| share["role"] }

    sign_in_as users(:bob) # an editor still does not manage the shares
    patch api_project_share_path(project, share_id), params: { role: "viewer" }, as: :json
    assert_response :forbidden
    assert_equal "editor", ProjectShare.find(share_id).role
  end

  test "a share made without a role is a viewer" do
    sign_in_as users(:alice)
    post api_project_shares_path(projects(:alice_song)), params: { email: "bob@example.com" }, as: :json
    assert_equal "viewer", response.parsed_body["role"]
  end

  test "only the owner sets who sees the contributions" do
    project = projects(:alice_song)
    project.shares.create!(user: users(:bob), role: "editor")
    sign_in_as users(:alice)
    patch api_project_path(project), params: { contributionsVisibility: "owner" }, as: :json
    assert_response :success
    assert_equal "owner", response.parsed_body["contributionsVisibility"]
    patch api_project_path(project), params: { contributionsVisibility: "nobody" }, as: :json
    assert_response :unprocessable_content

    sign_in_as users(:bob)
    patch api_project_path(project), params: { contributionsVisibility: "everyone" }, as: :json
    assert_response :forbidden
    assert_equal "owner", project.reload.contributions_visibility
  end
end
