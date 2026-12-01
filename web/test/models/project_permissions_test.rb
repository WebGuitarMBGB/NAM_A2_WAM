require "test_helper"

# The sharing rules of docs/PROJECT_SHARING.md, role by role.
class ProjectPermissionsTest < ActiveSupport::TestCase
  setup do
    @project = projects(:alice_song)
    @owner_track = tracks(:alice_rhythm)
    @carol, @dave, @erin = %w[carol dave erin].map { |name| User.create!(email: "#{name}@example.com", first_name: name.capitalize, last_name: "Test") }
    @project.shares.create!(user: users(:bob), role: "contributor")
    @project.shares.create!(user: @carol, role: "contributor")
    @project.shares.create!(user: @dave, role: "editor")
    @project.shares.create!(user: @erin, role: "viewer")
    @bob_track = @project.tracks.create!(name: "Bob solo", creator: users(:bob), position: 2)
    @carol_track = @project.tracks.create!(name: "Carol solo", creator: @carol, position: 3)
    @dave_track = @project.tracks.create!(name: "Dave keys", instrument: "keys", creator: @dave, position: 4)
  end

  def permissions(user) = @project.permissions_for(user)

  test "the owner does everything, editors edit every track, contributors their own, viewers listen" do
    rows = [ users(:alice), @dave, users(:bob), @erin ].map do |user|
      p = permissions(user)
      [ p.role, p.edit_project?, p.add_tracks?, p.reorder_tracks?, p.edit_track?(@owner_track), p.edit_track?(@bob_track) ]
    end
    assert_equal [
      [ "owner", true, true, true, true, true ],
      [ "editor", false, true, true, true, true ],
      [ "contributor", false, true, false, false, true ],
      [ "viewer", false, false, false, false, false ]
    ], rows
    assert_not permissions(@carol).edit_track?(@bob_track)
  end

  test "someone the project is not shared with has no role" do
    stranger = User.create!(email: "stranger@example.com", first_name: "Stranger", last_name: "Test")
    assert_nil permissions(stranger).role
    assert_not permissions(stranger).view?
    assert_not permissions(nil).view?
  end

  test "contributions visible to everyone show every track to every member" do
    all = @project.tracks.to_a
    [ users(:alice), @dave, users(:bob), @erin ].each { |user| assert_equal all, permissions(user).visible_tracks.to_a }
  end

  test "contributions visible to the owner hide the other contributors' tracks from contributors and viewers" do
    @project.update!(contributions_visibility: "owner")
    shared = [ @owner_track, tracks(:alice_drums), @dave_track ]
    assert_equal @project.tracks.to_a, permissions(users(:alice)).visible_tracks.to_a
    assert_equal @project.tracks.to_a, permissions(@dave).visible_tracks.to_a
    assert_equal (shared + [ @bob_track ]).sort_by(&:position), permissions(users(:bob)).visible_tracks.to_a
    assert_equal (shared + [ @carol_track ]).sort_by(&:position), permissions(@carol).visible_tracks.to_a
    assert_equal shared.sort_by(&:position), permissions(@erin).visible_tracks.to_a
  end

  test "the tracks of a member who left stay hidden when contributions are visible to the owner" do
    @project.update!(contributions_visibility: "owner")
    @project.shares.find_by(user: users(:bob)).destroy!
    assert_not_includes permissions(@carol).visible_tracks, @bob_track
    assert_includes permissions(users(:alice)).visible_tracks, @bob_track
  end

  test "the visibility of contributions is everyone or owner" do
    assert_equal "everyone", Project.new.contributions_visibility
    @project.contributions_visibility = "students"
    assert_not @project.valid?
  end

  test "a contributor's track may play through the contributor's preset, not a third user's" do
    track = @project.tracks.new(name: "Lead", instrument: "guitar", creator: users(:bob), preset: presets(:bob_lead), position: 5)
    assert track.valid?, track.errors.full_messages.to_sentence
    track.creator = @carol
    assert_not track.valid?
  end
end
