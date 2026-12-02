require "test_helper"

# The roles of docs/PROJECT_SHARING.md, enforced by the API.
class Api::ProjectRolesTest < ActionDispatch::IntegrationTest
  setup do
    @project = projects(:alice_song)
    @owner_track = tracks(:alice_rhythm)
    @carol, @dave, @erin = %w[carol dave erin].map { |name| User.create!(email: "#{name}@example.com", first_name: name.capitalize, last_name: "Test") }
    @project.shares.create!(user: users(:bob), role: "contributor")
    @project.shares.create!(user: @carol, role: "contributor")
    @project.shares.create!(user: @dave, role: "editor")
    @project.shares.create!(user: @erin, role: "viewer")
    @carol_track = @project.tracks.create!(name: "Carol solo", creator: @carol, position: 2)
    @carol_track.audio.attach(io: file_fixture("silence.wav").open, filename: "solo.wav", content_type: "audio/wav")
  end

  def track_ids = response.parsed_body["tracks"].map { |track| track["id"] }

  test "a contributor adds tracks and edits only their own" do
    sign_in_as users(:bob)
    post api_project_tracks_path(@project), params: { name: "Bob solo", instrument: "guitar" }, as: :json
    assert_response :created
    bob_track = Track.find(response.parsed_body["id"])
    assert_equal users(:bob), bob_track.creator

    patch api_project_track_path(@project, bob_track), params: { volume: 40 }, as: :json
    assert_response :success
    delete api_project_track_path(@project, bob_track), as: :json
    assert_response :success
    patch restore_api_project_track_path(@project, bob_track), as: :json
    assert_response :success

    patch api_project_track_path(@project, @owner_track), params: { volume: 1 }, as: :json
    assert_response :forbidden
    assert_equal "You can only change the tracks you added to this project", response.parsed_body["error"]
    delete api_project_track_path(@project, @carol_track), as: :json
    assert_response :forbidden
    patch order_api_project_tracks_path(@project), params: { ids: @project.tracks.ids.reverse }, as: :json
    assert_response :forbidden
    patch api_project_path(@project), params: { name: "Mine now" }, as: :json
    assert_response :forbidden
    assert_equal [ 80, "Alice song" ], [ @owner_track.reload.volume, @project.reload.name ]
  end

  test "an editor edits and reorders every track but not the project" do
    sign_in_as @dave
    patch api_project_track_path(@project, @carol_track), params: { volume: 30 }, as: :json
    assert_response :success
    patch order_api_project_tracks_path(@project), params: { ids: @project.tracks.order(:position).ids.reverse }, as: :json
    assert_response :success
    assert_equal({ "role" => "editor", "editProject" => false, "addTracks" => true, "editAllTracks" => true }, response.parsed_body["permissions"])
    delete api_project_path(@project), as: :json
    assert_response :forbidden
    assert Project.exists?(@project.id)
  end

  test "a viewer listens but cannot add or change tracks" do
    sign_in_as @erin
    get api_project_path(@project)
    assert_response :success
    assert_equal({ "role" => "viewer", "editProject" => false, "addTracks" => false, "editAllTracks" => false }, response.parsed_body["permissions"])
    get audio_api_project_track_path(@project, @carol_track)
    assert_response :success
    post api_project_tracks_path(@project), params: { name: "x" }, as: :json
    assert_response :forbidden
    patch api_project_track_path(@project, @owner_track), params: { volume: 1 }, as: :json
    assert_response :forbidden
  end

  test "with contributions visible to the owner, contributors never see each other's tracks" do
    @project.update!(contributions_visibility: "owner")
    dave_track = @project.tracks.create!(name: "Dave keys", instrument: "keys", creator: @dave, position: 3)

    sign_in_as users(:bob)
    get api_project_path(@project)
    assert_equal [ tracks(:alice_rhythm).id, tracks(:alice_drums).id, dave_track.id ].sort, track_ids.sort
    assert_equal "owner", response.parsed_body["contributionsVisibility"]
    get api_projects_path
    assert_equal 3, response.parsed_body.find { |project| project["id"] == @project.id }["trackCount"]

    # Hidden tracks are not found, so their existence is not revealed.
    get audio_api_project_track_path(@project, @carol_track)
    assert_response :not_found
    get preset_api_project_track_path(@project, @carol_track)
    assert_response :not_found
    patch api_project_track_path(@project, @carol_track), params: { volume: 1 }, as: :json
    assert_response :not_found

    sign_in_as @carol
    get api_project_path(@project)
    assert_includes track_ids, @carol_track.id

    [ users(:alice), @dave ].each do |user|
      sign_in_as user
      get api_project_path(@project)
      assert_includes track_ids, @carol_track.id
    end
  end

  test "a contributor records into their own personal track only" do
    bob_track = @project.tracks.create!(name: "Bob DI", origin: "personal", instrument: "guitar", factory_preset: "factory:british-edge", position: 3, creator: users(:bob))
    owner_track = @project.tracks.create!(name: "Alice DI", origin: "personal", instrument: "guitar", factory_preset: "factory:british-edge", position: 4, creator: users(:alice))
    metadata = { version: 1, sessionId: SecureRandom.uuid, sampleRate: 48000, channels: 1, frames: 4, capturedFrames: 4,
      startProjectFrame: 0, compensationFrames: 0, calibration: "uncalibrated", capturePresetSnapshot: { version: 2, a: { entries: [] } } }
    samples = [ 0.125, -0.5, 0.75, 1.25 ].pack("e*")
    wav = "RIFF" + [ 36 + samples.bytesize ].pack("V") + "WAVEfmt " + [ 16 ].pack("V") + [ 3, 1 ].pack("v2") + [ 48000, 192000 ].pack("V2") + [ 4, 32 ].pack("v2") + "data" + [ samples.bytesize ].pack("V") + samples
    record = ->(track) do
      file = Tempfile.new([ "di", ".wav" ]).tap { |f| f.binmode; f.write(wav); f.rewind }
      post recording_api_project_track_path(@project, track), params: { metadata: metadata.to_json, expectedUpdatedAt: track.updated_at.iso8601(3), audio: Rack::Test::UploadedFile.new(file.path, "audio/wav") }
    end

    sign_in_as users(:bob)
    record.call(owner_track)
    assert_response :forbidden
    record.call(bob_track)
    assert_response :success
    assert_equal wav, bob_track.reload.audio.download
  end

  test "a contributor imports audio into the shared project, a viewer cannot" do
    sign_in_as users(:bob)
    post from_backing_api_projects_path, params: { projectId: @project.id, audio: fixture_file_upload("silence.wav", "audio/wav") }
    assert_response :created
    assert_equal [ @project.id, users(:bob).id ], [ response.parsed_body["id"], Track.find(response.parsed_body["importedTrackId"]).creator_id ]

    sign_in_as @erin
    assert_no_difference("Track.count") do
      post from_backing_api_projects_path, params: { projectId: @project.id, audio: fixture_file_upload("silence.wav", "audio/wav") }
    end
    assert_response :not_found
  end

  test "each track names its author so members see whose it is" do
    sign_in_as users(:bob)
    get api_project_path(@project), as: :json
    assert_response :success
    carol = response.parsed_body["tracks"].find { |track| track["id"] == @carol_track.id }
    assert_equal [ @carol.id, "Carol Test" ], carol.values_at("creatorId", "creatorName")
  end
end
