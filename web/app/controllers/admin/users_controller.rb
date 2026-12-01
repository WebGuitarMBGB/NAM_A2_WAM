# Users, newest first, with their access flags and a few usage counts. An
# admin can also correct a user's name.
class Admin::UsersController < Admin::BaseController
  before_action :set_user, only: %i[edit update]

  def index
    @users = User.order(created_at: :desc, id: :desc)
      .select("users.*",
        "(SELECT COUNT(*) FROM backing_tracks WHERE backing_tracks.user_id = users.id) AS backing_tracks_count",
        "(SELECT COUNT(*) FROM projects WHERE projects.user_id = users.id) AS projects_count")
  end

  def edit
    load_stats
  end

  def update
    attributes = params.require(:user).permit(:first_name, :last_name, :admin, :youtube_import)
    # An admin cannot remove their own access and lock themselves out.
    attributes.delete(:admin) if @user == current_user
    if @user.update(attributes)
      redirect_to edit_admin_user_path(@user), notice: "Saved."
    else
      load_stats
      render :edit, status: :unprocessable_entity
    end
  end

  private
    def set_user
      @user = User.find(params[:id])
    end

    def load_stats
      @stats = {
        "Play tracks" => @user.backing_tracks.count,
        "Studio projects" => @user.projects.count,
        "Projects shared with them" => @user.project_shares.count,
        "Presets" => @user.presets.count
      }
      @last_seen_at = @user.sessions.maximum(:last_seen_at)
    end
end
