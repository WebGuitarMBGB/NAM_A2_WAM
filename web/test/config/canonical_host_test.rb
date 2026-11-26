require "test_helper"
require Rails.root.join("lib/middleware/canonical_host").to_s

class CanonicalHostTest < ActiveSupport::TestCase
  setup do
    app = ->(_env) { [ 200, { "content-type" => "text/plain" }, [ "app" ] ] }
    @request = Rack::MockRequest.new(CanonicalHost.new(app, host: "fretwork.eu", aliases: [ "www.fretwork.eu" ]))
  end

  test "redirects an alias host to the canonical host with path and query" do
    response = @request.get("http://www.fretwork.eu/rack/index.html?code=abc&state=1")
    assert_equal 301, response.status
    assert_equal "https://fretwork.eu/rack/index.html?code=abc&state=1", response.location
  end

  test "redirects static files and non-GET requests on the alias too" do
    assert_equal "https://fretwork.eu/rack/main.js", @request.get("https://www.fretwork.eu/rack/main.js").location
    assert_equal 301, @request.post("https://www.fretwork.eu/sign_in").status
  end

  test "passes the canonical host and other hosts through" do
    assert_equal "app", @request.get("https://fretwork.eu/rack/").body
    assert_equal "app", @request.get("http://10.0.0.5/up").body
  end
end
