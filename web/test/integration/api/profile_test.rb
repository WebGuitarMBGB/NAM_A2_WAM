require "test_helper"

class Api::ProfileTest < ActionDispatch::IntegrationTest
  test "renames the signed-in user" do
    sign_in_as users(:alice)
    patch api_profile_path, params: { firstName: " Alicia ", lastName: "Keys" }, as: :json
    assert_response :success
    assert_equal [ "Alicia", "Keys", "Alicia Keys" ], response.parsed_body["user"].values_at("firstName", "lastName", "name")
    assert_equal "Alicia Keys", users(:alice).reload.display_name
  end

  test "a blank or too long name is refused and nothing changes" do
    sign_in_as users(:alice)
    patch api_profile_path, params: { firstName: "", lastName: "Keys" }, as: :json
    assert_response :unprocessable_content
    assert_match(/First name/, response.parsed_body["error"])

    patch api_profile_path, params: { firstName: "Alice", lastName: "a" * 51 }, as: :json
    assert_response :unprocessable_content
    assert_equal "Alice Martin", users(:alice).reload.display_name
  end

  test "needs a session" do
    patch api_profile_path, params: { firstName: "Mallory", lastName: "X" }, as: :json
    assert_response :unauthorized
  end
end
