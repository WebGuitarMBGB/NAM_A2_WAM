require "test_helper"

class Admin::UsersTest < ActionDispatch::IntegrationTest
  setup do
    @admin = users(:alice)
    @admin.update!(admin: true)
    @bob = users(:bob)
  end

  test "hides the admin from visitors and non-admin users" do
    get admin_root_path
    assert_response :not_found

    sign_in_as @bob
    get admin_users_path
    assert_response :not_found
    get edit_admin_user_path(@admin)
    assert_response :not_found
    patch admin_user_path(@bob), params: { user: { admin: "1" } }
    assert_response :not_found
    assert_not @bob.reload.admin?
  end

  test "lists users newest first with their counts" do
    @bob.update!(created_at: 1.day.from_now)
    @bob.backing_tracks.new(name: "Jam").save!(validate: false)
    sign_in_as @admin

    get admin_root_path
    assert_response :success
    emails = css_select(".admin-user-link").map(&:text)
    assert_equal %w[bob@example.com alice@example.com], emails.first(2)
    bob_row = css_select("tbody tr").first.css("td.num").map { it.text.strip }
    assert_equal [ "1", @bob.projects.count.to_s ], bob_row
  end

  test "shows a user's stats and grants access" do
    sign_in_as @admin
    get edit_admin_user_path(@bob)
    assert_response :success
    assert_select ".admin-stat dt", "Studio projects"

    patch admin_user_path(@bob), params: { user: { admin: "1", youtube_import: "1" } }
    assert_redirected_to edit_admin_user_path(@bob)
    assert @bob.reload.admin?
    assert @bob.youtube_import?

    patch admin_user_path(@bob), params: { user: { admin: "0", youtube_import: "0" } }
    assert_not @bob.reload.admin?
    assert_not @bob.youtube_import?
  end

  test "an admin corrects a user's name without touching their access" do
    @bob.update!(youtube_import: true)
    sign_in_as @admin
    get edit_admin_user_path(@bob)
    assert_select "input[name='user[first_name]'][value=Bob][required]"

    patch admin_user_path(@bob), params: { user: { first_name: " Robert ", last_name: "Durand" } }
    assert_redirected_to edit_admin_user_path(@bob)
    assert_equal "Robert Durand", @bob.reload.display_name
    assert @bob.youtube_import?

    patch admin_user_path(@bob), params: { user: { first_name: "", last_name: "Durand" } }
    assert_response :unprocessable_entity
    assert_select "section[aria-labelledby=name-title] .auth-error", /First name can.t be blank/
    assert_select "section[aria-labelledby=access-title] .auth-error", count: 0
    assert_equal "Robert", @bob.reload.first_name
  end

  test "an admin cannot remove their own admin access" do
    sign_in_as @admin
    patch admin_user_path(@admin), params: { user: { admin: "0", youtube_import: "1" } }
    assert_redirected_to edit_admin_user_path(@admin)
    assert @admin.reload.admin?
    assert @admin.youtube_import?
  end
end
