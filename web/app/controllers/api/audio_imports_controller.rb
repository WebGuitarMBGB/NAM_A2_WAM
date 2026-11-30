class Api::AudioImportsController < Api::BaseController
  # The audio comes from the user's machine (public/youtube-import.sh): only
  # users granted users.youtube_import may start a YouTube import.
  def capabilities
    render json: {available:current_user.youtube_import?,maxDuration:AudioImport::MAX_DURATION,maxBytes:AudioImport::MAX_BYTES}
  end
  def index
    # Recover jobs interrupted by a server restart; never poll forever.
    AudioImport.expire_stale!()
    render json: current_user.audio_imports.order(created_at: :desc).limit(10).map(&:snapshot)
  end
  def create
    return render json:{error:"YouTube import is not enabled for this account"},status: :forbidden unless current_user.youtube_import?
    url=AudioImport.youtube_url(json_body["url"])
    AudioImport.expire_stale!
    destination = json_body.slice("projectId", "name", "target")
    destination.delete("target") unless destination["target"] == "play"
    Project.accepting_tracks_from(current_user, destination["projectId"]) || raise(ActiveRecord::RecordNotFound) if destination["projectId"].present?
    record=current_user.with_lock do
      raise ArgumentError,"An import is already running" if current_user.audio_imports.where(state:AudioImport::ACTIVE).exists?
      current_user.audio_imports.create!(url:, destination:)
    end
    render json:record.snapshot,status: :accepted
  rescue ArgumentError => error
    render json:{error:error.message},status: :unprocessable_content
  end
  def show
    render json: current_user.audio_imports.find(params[:id]).snapshot
  end
  def destroy
    current_user.with_lock do
      record=current_user.audio_imports.find(params[:id])
      record.update!(state:"cancelled",message:"Import cancelled",progress:nil) if AudioImport::ACTIVE.include?(record.state)
      render json:record.snapshot
    end
  end
end
