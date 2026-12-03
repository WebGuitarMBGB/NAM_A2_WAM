require "test_helper"

# Chrome restores a discarded tab, and goes back or forward, from its disk
# cache without asking the server, however old the copy: a week-old project
# list came back after a tab sat in the background. Everything that depends
# on the signed-in user is sent with no-store; immutable audio stays cacheable.
class NoStoreTest < ActionDispatch::IntegrationTest
  include SignInHelper

  def assert_no_store
    assert_equal "no-store", response.headers["Cache-Control"], "#{request.path} (#{response.status})"
  end

  test "the rack page is never stored, signed out or in" do
    get "/rack/"
    assert_response :success
    assert_no_store

    sign_in_as users(:alice)
    get "/rack/"
    assert_response :success
    assert_no_store
  end

  test "account and API answers are never stored, including refusals" do
    get "/api/projects"
    assert_response :unauthorized
    assert_no_store

    get "/api/me"
    assert_no_store

    sign_in_as users(:alice)
    %w[/api/me /api/projects /api/presets /api/backing_tracks].each do |path|
      get path
      assert_response :success
      assert_no_store
    end
  end

  test "saved backing-track audio keeps its private cache" do
    sign_in_as users(:alice)
    post "/api/backing_tracks", params: { name: "Jam", audio: fixture_file_upload("tone.wav", "audio/wav"), duration: "1.5" }
    assert_no_store

    get response.parsed_body["url"]
    assert_response :success
    assert_equal %w[max-age=3600 private], response.headers["Cache-Control"].split(/,\s*/).sort
  end
end
