require "test_helper"
require "digest"

class Api::ProjectTablaturesTest < ActionDispatch::IntegrationTest
  test "owner can save unsynced tablature, update alignment, share read access, and delete" do
    sign_in_as users(:alice)
    project = projects(:alice_song)
    gp_bytes = "FAKE-GP5-BINARY-CONTENT-123456"
    expected_sha = Digest::SHA256.hexdigest(gp_bytes)

    file = Rack::Test::UploadedFile.new(StringIO.new(gp_bytes), "application/octet-stream", true, original_filename: "groove.gp5")
    put api_project_tablature_path(project), params: {
      file: file,
      fileName: "groove.gp5",
      title: "Groove",
      barCount: 32,
      visibleTrackIndices: "[0,2]",
      viewState: '{"zoom":1.15,"expanded":true,"staveProfile":"Tab"}',
    }
    assert_response :success
    tab = response.parsed_body
    assert_equal "groove.gp5", tab["fileName"]
    assert_equal expected_sha, tab["sha256"]
    assert_equal false, tab["synced"]
    assert_equal [ 0, 2 ], tab["visibleTrackIndices"]
    assert_equal({ "zoom" => 1.15, "expanded" => true, "staveProfile" => "Tab" }, tab["viewState"])
    assert_nil tab["alignment"]
    assert tab["fileUrl"].present?

    # Project payload includes tablature and file download streams exact bytes.
    get api_project_path(project)
    assert_response :success
    assert_equal true, response.parsed_body["hasTablature"]
    assert_equal false, response.parsed_body["tablatureSynced"]
    assert_equal "groove.gp5", response.parsed_body.dig("tablature", "fileName")

    get tab["fileUrl"]
    assert_response :success
    assert_equal gp_bytes, response.body

    # Update alignment via JSON without re-uploading GP file.
    alignment = {
      schema: "fretwork.tab-alignment",
      version: 1,
      score: { sha256: expected_sha },
      syncPoints: [ { barIndex: 0, barPosition: 0, barOccurence: 0, audioSec: 0.5 } ],
    }
    put api_project_tablature_path(project), params: {
      alignment: alignment,
      visibleTrackIndices: [ 0 ],
      viewState: { zoom: 0.8, expanded: false, staveProfile: "Tab", layoutMode: "ribbon", dockHeight: 280 },
    }, as: :json
    assert_response :success
    assert_equal true, response.parsed_body["synced"]
    assert_equal [ 0 ], response.parsed_body["visibleTrackIndices"]
    assert_equal "ribbon", response.parsed_body.dig("viewState", "layoutMode")
    assert_equal 280, response.parsed_body.dig("viewState", "dockHeight")
    assert_equal 0.5, response.parsed_body.dig("alignment", "syncPoints", 0, "audioSec")

    # Shared member can download the GP file, but cannot overwrite or delete it.
    project.shares.create!(user: users(:bob), role: "viewer")
    sign_in_as users(:bob)
    get api_project_path(project)
    assert_response :success
    assert_equal true, response.parsed_body.dig("tablature", "synced")
    get response.parsed_body.dig("tablature", "fileUrl")
    assert_response :success
    assert_equal gp_bytes, response.body

    put api_project_tablature_path(project), params: { alignment: nil }, as: :json
    assert_response :forbidden
    delete api_project_tablature_path(project)
    assert_response :forbidden

    # Owner deletes tablature.
    sign_in_as users(:alice)
    delete api_project_tablature_path(project)
    assert_response :no_content
    get api_project_path(project)
    assert_response :success
    assert_equal false, response.parsed_body["hasTablature"]
    assert_nil response.parsed_body["tablature"]
  end

  test "rejects non Guitar Pro extension" do
    sign_in_as users(:alice)
    project = projects(:alice_song)
    bad = Rack::Test::UploadedFile.new(StringIO.new("not a gp"), "text/plain", true, original_filename: "notes.txt")
    put api_project_tablature_path(project), params: { file: bad, fileName: "notes.txt" }
    assert_response :unprocessable_content
  end
end
