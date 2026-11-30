require "test_helper"

class ProjectShareTest < ActiveSupport::TestCase
  test "shares a project once with a user other than its owner" do
    assert_not ProjectShare.new(project: projects(:bob_jam), user: users(:alice)).valid?
    assert_not ProjectShare.new(project: projects(:bob_jam), user: users(:bob)).valid?
    assert ProjectShare.new(project: projects(:alice_song), user: users(:bob)).valid?
  end

  test "is a viewer, contributor or editor, viewer by default" do
    share = ProjectShare.new(project: projects(:alice_song), user: users(:bob))
    assert_equal "viewer", share.role
    %w[contributor editor].each { |role| share.role = role; assert share.valid? }
    share.role = "owner"
    assert_not share.valid?
  end

  test "deleting a contributor hands the tracks they added to the project owner" do
    project = projects(:alice_song)
    project.shares.create!(user: users(:bob), role: "contributor")
    track = project.tracks.create!(name: "Bob solo", creator: users(:bob), position: 2)
    users(:bob).destroy!
    assert_equal users(:alice), track.reload.creator
  end

  test "deleting a user deletes their projects and the shares they received" do
    assert_difference -> { Project.count } => -1, -> { ProjectShare.count } => -1 do
      users(:alice).destroy!
    end
  end
end
