require "test_helper"

# A member's own mix of the tracks they cannot edit (docs/PROJECT_SHARING.md).
class Api::TrackMixesTest < ActionDispatch::IntegrationTest
  setup do
    @project = projects(:alice_song)
    @track = tracks(:alice_rhythm) # volume 80 in the shared mix
    @project.shares.create!(user: users(:bob), role: "viewer")
  end

  def track_in_project(user, track = @track)
    sign_in_as user
    get api_project_path(@project)
    response.parsed_body["tracks"].find { |row| row["id"] == track.id }
  end

  test "a viewer's own mix is heard by them only and goes back to the shared mix" do
    sign_in_as users(:bob)
    patch api_project_track_mix_path(@project, @track), params: { volume: 20, mute: true }, as: :json
    assert_response :success
    assert_equal [ 20, true ], response.parsed_body.values_at("volume", "mute")
    assert_equal 80, response.parsed_body.dig("sharedMix", "volume")
    assert_equal 80, @track.reload.volume

    bob_view = track_in_project(users(:bob))
    assert_equal [ 20, true, 80, false ], [ bob_view["volume"], bob_view["mute"], bob_view.dig("sharedMix", "volume"), bob_view.dig("sharedMix", "mute") ]
    alice_view = track_in_project(users(:alice))
    assert_equal [ 80, false, nil ], alice_view.values_at("volume", "mute", "sharedMix")

    # Shared changes still reach the values the member did not override.
    @track.update!(pan: -30)
    assert_equal [ 20, -30 ], track_in_project(users(:bob)).values_at("volume", "pan")

    patch api_project_track_mix_path(@project, @track), params: { volume: nil }, as: :json
    assert_equal [ 80, true ], response.parsed_body.values_at("volume", "mute")
    patch api_project_track_mix_path(@project, @track), params: { mute: nil }, as: :json
    assert_nil response.parsed_body["sharedMix"]
    assert_not TrackMix.exists?(user: users(:bob))

    patch api_project_track_mix_path(@project, @track), params: { solo: true }, as: :json
    delete api_project_track_mix_path(@project, @track), as: :json
    assert_response :success
    assert_equal false, response.parsed_body["solo"]
    assert_not TrackMix.exists?(user: users(:bob))
  end

  test "rejects invalid values" do
    sign_in_as users(:bob)
    patch api_project_track_mix_path(@project, @track), params: { volume: 101 }, as: :json
    assert_response :unprocessable_content
    patch api_project_track_mix_path(@project, @track), params: { mute: "yes" }, as: :json
    assert_response :unprocessable_content
    patch api_project_track_mix_path(@project, @track), params: { name: "x" }, as: :json
    assert_response :bad_request
    assert_not TrackMix.exists?
  end

  test "whoever can edit a track changes its shared mix, not an own mix" do
    @project.shares.find_by(user: users(:bob)).update!(role: "contributor")
    bob_track = @project.tracks.create!(name: "Bob solo", creator: users(:bob), position: 2)
    sign_in_as users(:bob)
    patch api_project_track_mix_path(@project, bob_track), params: { volume: 10 }, as: :json
    assert_response :forbidden
    patch api_project_track_mix_path(@project, @track), params: { volume: 10 }, as: :json
    assert_response :success

    sign_in_as users(:alice)
    patch api_project_track_mix_path(@project, @track), params: { volume: 10 }, as: :json
    assert_response :forbidden
  end

  test "an own mix stops applying once the member can edit the track" do
    TrackMix.create!(track: @track, user: users(:bob), volume: 5)
    @project.shares.find_by(user: users(:bob)).update!(role: "editor")
    assert_equal [ 80, nil ], track_in_project(users(:bob)).values_at("volume", "sharedMix")
  end

  test "hidden tracks and strangers have no own mix; leaving drops it" do
    @project.update!(contributions_visibility: "owner")
    carol = User.create!(email: "carol@example.com", first_name: "Carol", last_name: "Test")
    @project.shares.create!(user: carol, role: "contributor")
    carol_track = @project.tracks.create!(name: "Carol solo", creator: carol, position: 2)
    sign_in_as users(:bob)
    patch api_project_track_mix_path(@project, carol_track), params: { volume: 10 }, as: :json
    assert_response :not_found

    patch api_project_track_mix_path(@project, @track), params: { volume: 10 }, as: :json
    delete mine_api_project_shares_path(@project), as: :json
    assert_not TrackMix.exists?(user: users(:bob))

    patch api_project_track_mix_path(@project, @track), params: { volume: 10 }, as: :json
    assert_response :not_found
  end
end
