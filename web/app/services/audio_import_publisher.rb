# Publishes the audio of an AudioImport: a Play backing track (target "play")
# or the original track of a new or chosen Studio project. The audio file comes
# from the user's machine (public/youtube-import.sh); the server never downloads.
class AudioImportPublisher
  def initialize(record)
    @record = record
  end

  # path: a local audio file already checked; metadata: the import provenance.
  # Errors leave the import in "error" with no blob, project or track behind.
  def publish(path, metadata, filename:, content_type:)
    @record.user.with_lock do
      return unless AudioImport::ACTIVE.include?(@record.reload.state)
      size = File.size(path)
      blob = File.open(path, "rb") { |io| ActiveStorage::Blob.build_after_unfurling(io:, filename:, content_type:) }
      if @record.destination["target"] == "play"
        publish_backing_track(path, metadata, blob, size)
      else
        publish_studio_track(path, metadata, blob, size)
      end
    end
  rescue => error
    AudioImport.where(id: @record.id, state: AudioImport::ACTIVE).update_all(state: "error", message: error.message.to_s.truncate(300), progress: nil, updated_at: Time.current)
  end

  private
    # Imported from Play: a backing track of the user, no Studio project.
    def publish_backing_track(path, metadata, blob, size)
      raise "Account audio quota exceeded" if BackingTrack.quota_exceeded?(@record.user, size)
      track = @record.user.backing_tracks.new(source: "youtube", name: (metadata["title"].presence || "YouTube audio").truncate(80), duration: metadata["duration"].presence, import_metadata: metadata)
      upload(blob, path) do
        track.audio.attach(blob); track.save!
        @record.update!(state: "ready", progress: 100, message: "Audio ready in Play", metadata: metadata.merge("backingTrackId" => track.id))
      end
    end

    # Imported from Studio: the original track of a new or chosen project.
    def publish_studio_track(path, metadata, blob, size)
      destination = @record.destination
      project = if destination["projectId"].present?
        Project.accepting_tracks_from(@record.user, destination["projectId"]) || raise("Destination project is no longer available")
      else
        @record.user.projects.build(name: (destination["name"].presence || metadata["title"].presence || "YouTube audio").truncate(120), bpm: 120)
      end
      # Every track of a project counts toward its owner's storage.
      raise "Account audio quota exceeded" if Separation.storage_bytes(project.user.projects) + size > Separation::USER_QUOTA
      project.save! if project.new_record?
      raise "Project audio quota exceeded" if Separation.storage_bytes(Project.where(id: project.id)) + size > Separation::PROJECT_QUOTA
      track = project.tracks.new(origin: "original", instrument: "other", position: (project.tracks.maximum(:position) || -1) + 1, name: (metadata["title"].presence || project.name).truncate(80), creator: @record.user, import_metadata: metadata)
      upload(blob, path) do
        track.audio.attach(blob); track.save!
        @record.update!(state: "ready", progress: 100, project_id: project.id, message: "Audio ready in Studio", metadata: metadata.merge("sourceTrackId" => track.id))
      end
    end

    def upload(blob, path)
      blob.save!; File.open(path, "rb") { |io| blob.upload_without_unfurling(io) }; yield
    rescue
      blob.purge; raise
    end
end
