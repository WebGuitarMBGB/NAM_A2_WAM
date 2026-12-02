# GET /api/me — current user (or null) and a fresh CSRF token. The rack calls
# it when another tab signs in or out, so it can update without reloading.
class AccountsController < ApplicationController
  before_action :forbid_storage

  def show
    render json: account_payload
  end
end
