require "test_helper"

class UserTest < ActiveSupport::TestCase
  test "normalizes and validates email" do
    user = User.create!(email: "  Carol@Example.COM ", first_name: "Carol", last_name: "Test")
    assert_equal "carol@example.com", user.email
    assert_not User.new(email: "CAROL@example.com", first_name: "Carol", last_name: "Test").valid?
    assert_not User.new(email: "not-an-email", first_name: "Carol", last_name: "Test").valid?
  end

  test "requires first and last name, squished and at most 50 characters" do
    user = User.new(email: "carol@example.com", first_name: "  Marie   Claire ", last_name: " de  La Tour ")
    assert user.valid?
    assert_equal [ "Marie Claire", "de La Tour" ], [ user.first_name, user.last_name ]
    assert_equal "Marie Claire de La Tour", user.display_name

    assert_not User.new(email: "carol@example.com", first_name: "   ", last_name: "Test").valid?
    assert_not User.new(email: "carol@example.com", first_name: "Carol").valid?
    assert_not User.new(email: "carol@example.com", first_name: "a" * 51, last_name: "Test").valid?
  end

  test "account json exposes only public fields" do
    json = users(:alice).account_json
    assert_equal %i[id email name firstName lastName preferences admin].sort, json.keys.sort
    assert_equal "Alice Martin", json[:name]
    assert_equal [ "Alice", "Martin" ], json.values_at(:firstName, :lastName)
    assert_equal false, json[:admin]
  end
end
