# Renders the rack page. Everything it loads (JS modules, WASM, models, IRs)
# is served statically from public/rack/, so relative imports keep working.
class RackController < ApplicationController
  # The rack needs AudioWorklet, WASM SIMD and SharedArrayBuffer.
  allow_browser versions: :modern
  # The page embeds the signed-in user: never restored from the disk cache.
  before_action :forbid_storage

  def show
    # Relative URLs in the page ("./main.js") need the trailing slash. The
    # router strips it from request.path, so check the original request.
    path = request.original_fullpath.split("?", 2).first
    return redirect_to("/rack/", status: :moved_permanently) unless path.end_with?("/", "/index.html")

    @current_user_payload = current_user&.account_json
    # FRETWORK_DEV_TOOLS=1 (web/.env in development, see .env.example) shows developer tools in the rack.
    @dev_tools = ENV["FRETWORK_DEV_TOOLS"] == "1"
    # Only users granted users.youtube_import see the YouTube import in Play and Studio.
    @youtube_import = current_user&.youtube_import? || false
    # In development and test the page is built from examples/wam/index.html
    # on every request (see lib/dev_sources.rb), so it never needs bin/rack-sync.
    if Rails.env.local?
      render inline: RackView.generate, layout: false
    else
      render layout: false
    end
  end
end
