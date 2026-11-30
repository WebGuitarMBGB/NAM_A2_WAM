require "test_helper"

class TrackMixTest < ActiveSupport::TestCase
  test "overrides each mix value only when set, within the track ranges, once per member and track" do
    mix = TrackMix.create!(track: tracks(:alice_rhythm), user: users(:bob), mute: true)
    assert_equal [ nil, nil, true, nil ], mix.values_at(*TrackMix::ATTRIBUTES)
    assert_not TrackMix.new(track: tracks(:alice_rhythm), user: users(:bob)).valid?
    assert_not TrackMix.new(track: tracks(:alice_drums), user: users(:bob), volume: 101).valid?
    assert_not TrackMix.new(track: tracks(:alice_drums), user: users(:bob), pan: -101).valid?
  end

  test "goes away with its track or its member" do
    TrackMix.create!(track: tracks(:alice_rhythm), user: users(:bob), mute: true)
    TrackMix.create!(track: tracks(:alice_drums), user: users(:bob), volume: 20)
    assert_difference("TrackMix.count", -1) { tracks(:alice_rhythm).destroy! }
    assert_difference("TrackMix.count", -1) { users(:bob).destroy! }
  end
end
