# Admin pages (server-rendered). Anyone who is not a signed-in admin gets a
# 404, so the section does not reveal that it exists.
class Admin::BaseController < ApplicationController
  layout "admin"
  before_action :require_admin

  private
    def require_admin
      raise ActionController::RoutingError, "Not Found" unless current_user&.admin?
    end
end
