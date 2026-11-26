# Permanently redirects requests made on an alias host (www.fretwork.eu) to
# the canonical host, keeping the path and query string. It runs before host
# authorization and the static file server, so aliases never serve content.
class CanonicalHost
  def initialize(app, host:, aliases:)
    @app = app
    @host = host
    @aliases = aliases
  end

  def call(env)
    request = Rack::Request.new(env)
    return @app.call(env) unless @aliases.include?(request.host)

    location = "https://#{@host}#{request.fullpath}"
    [ 301, { "location" => location, "content-type" => "text/html", "content-length" => "0" }, [] ]
  end
end
