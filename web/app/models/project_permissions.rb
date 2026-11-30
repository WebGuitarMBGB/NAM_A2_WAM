# What a user may do in a project, from their role. The single source of the
# sharing rules in docs/PROJECT_SHARING.md.
class ProjectPermissions
  attr_reader :project, :user, :role

  def initialize(project, user)
    @project = project
    @user = user
    # project.shares is read whole (and preloaded by the projects list) so
    # that checking many projects or tracks does not query per row.
    @role = if user && project.owned_by?(user) then "owner"
    elsif user then project.shares.find { |share| share.user_id == user.id }&.role
    end
  end

  def view? = role.present?
  def owner? = role == "owner"
  def edit_project? = owner?
  def add_tracks? = %w[owner editor contributor].include?(role)
  def edit_all_tracks? = %w[owner editor].include?(role)
  alias_method :reorder_tracks?, :edit_all_tracks?

  # Edit, record into, remove or restore this track, and set its shared mix.
  def edit_track?(track)
    edit_all_tracks? || (role == "contributor" && track.creator_id == user.id)
  end

  # The project's tracks this user sees. When contributions are visible to
  # the owner only, a contributor or viewer sees the tracks with no author,
  # the owner's and editors' tracks and their own, never the other
  # contributors' tracks.
  def visible_tracks(tracks = project.tracks)
    return tracks if all_tracks_visible?

    tracks.where(creator_id: nil).or(tracks.where(creator_id: visible_authors))
  end

  def visible_track?(track)
    all_tracks_visible? || track.creator_id.nil? || visible_authors.include?(track.creator_id)
  end

  def as_json(*)
    { role:, editProject: edit_project?, addTracks: add_tracks?, editAllTracks: edit_all_tracks? }
  end

  private
    def all_tracks_visible? = edit_all_tracks? || project.contributions_visibility == "everyone"

    def visible_authors
      @visible_authors ||= [ project.user_id, user&.id, *project.shares.select { |share| share.role == "editor" }.map(&:user_id) ].compact
    end
end
