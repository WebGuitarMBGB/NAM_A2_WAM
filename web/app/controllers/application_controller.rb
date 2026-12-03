class ApplicationController < ActionController::Base
  include Authentication

  private
    # Pages and JSON that depend on the signed-in user must never sit in the
    # browser's disk cache: Chrome restores a discarded tab, or goes back or
    # forward, from that cache without asking the server, even when the copy
    # is days old (a project list from a week before, a former account).
    # no-store keeps them out of it and drops a copy stored earlier.
    def forbid_storage
      response.headers["Cache-Control"] = "no-store"
    end
end
