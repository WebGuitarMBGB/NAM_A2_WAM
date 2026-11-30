# A member's own mix of a track they cannot edit (docs/PROJECT_SHARING.md).
# Whoever can edit the track changes its shared mix through the track instead.
class Api::Projects::TrackMixesController < Api::BaseController
  include ProjectAccess

  # PATCH /api/projects/:project_id/tracks/:track_id/mix { volume, pan, mute, solo }
  # A value sent as null goes back to the shared one.
  def update
    attributes = json_body.slice(*TrackMix::ATTRIBUTES)
    raise ActionController::ParameterMissing, :mix if attributes.empty?
    unless attributes.slice("mute", "solo").values.all? { |value| [ true, false, nil ].include?(value) }
      return render json: { error: "mute and solo must be true, false or null" }, status: :unprocessable_content
    end

    mix = TrackMix.find_or_initialize_by(track:, user: current_user)
    mix.assign_attributes(attributes)
    if mix.values_at(*TrackMix::ATTRIBUTES).all?(&:nil?)
      mix.destroy! if mix.persisted?
      render json: ProjectJson.track(track)
    else
      mix.save!
      render json: ProjectJson.own_mix(ProjectJson.track(track), mix)
    end
  end

  # DELETE: back to the shared mix.
  def destroy
    TrackMix.where(track:, user: current_user).delete_all
    render json: ProjectJson.track(track)
  end

  private
    def track
      @track ||= visible_track(params[:track_id]).tap do |track|
        raise ProjectAccess::NotAllowed, "You can edit this track: change its shared mix instead" if permissions.edit_track?(track)
      end
    end
end
