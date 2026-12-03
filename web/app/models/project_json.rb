# API payloads of projects and tracks (camelCase, like the other /api routes).
module ProjectJson
  extend self

  # Only the tracks the viewer may see count (docs/PROJECT_SHARING.md).
  def summary(project, viewer, track_count: nil, tracks: nil)
    tracks ||= visible_tracks(project, viewer, project.tracks)
    { id: project.id, name: project.name, bpm: project.bpm, bpmSource: project.bpm_source, timeSignature: project.time_signature, owned: project.owned_by?(viewer),
      owner: { id: project.user.id, name: project.user.display_name }, trackCount: track_count || visible_track_count(project, tracks),
      hasTablature: project.tablature.present?, tablatureSynced: project.tablature&.synced? || false,
      duration: duration(tracks), createdAt: project.created_at, updatedAt: project.updated_at }
  end

  def full(project, viewer)
    permissions = project.permissions_for(viewer)
    tracks = visible_tracks(project, viewer, project.tracks.with_attached_audio.includes(:preset, :separation, :creator))
    mixes = viewer ? TrackMix.where(user: viewer, track_id: tracks.map(&:id)).index_by(&:track_id) : {}
    track_json = tracks.map do |track|
      json = self.track(track)
      mix = mixes[track.id]
      mix && !permissions.edit_track?(track) ? own_mix(json, mix) : json
    end
    json = summary(project, viewer, track_count: visible_track_count(project, tracks), tracks: tracks).merge(tracks: track_json)
    json[:permissions] = permissions.as_json
    json[:contributionsVisibility] = project.contributions_visibility
    batches = viewer && project.owned_by?(viewer) ? project.separations : project.separations.where(state: "ready")
    json[:separations] = batches.includes(:creator, :parts).order(:created_at).map { |separation| self.separation(separation) }
    json[:activeSeparationId] = project.active_separation_id
    json[:shares] = project.shares.includes(:user).order(:created_at).map { |share| self.share(share) } if json[:owned]
    json[:invitations] = project.invitations.order(:created_at).map { |invitation| self.invitation(invitation) } if json[:owned]
    json[:tablature] = self.tablature(project.tablature)
    json
  end

  # Filtered in memory: the projects list preloads tracks and shares.
  def visible_tracks(project, viewer, tracks)
    permissions = project.permissions_for(viewer)
    tracks.to_a.select { |track| permissions.visible_track?(track) }
  end

  # Count the restored deck, not the archive of every separation and mix.
  def visible_track_count(project, tracks = project.tracks)
    tracks.count { |track| visible?(track) }
  end

  # Seconds of the longest visible track, from the analyzed audio (nil until analyzed).
  def duration(tracks)
    tracks.select { |track| visible?(track) && track.audio.attached? }.filter_map { |track| track.audio.blob.metadata["duration"] }.max
  end

  def visible?(track) = track.timeline_visible && !track.removed_at && track.origin != "mix"

  def separation(separation)
    { id: separation.id, state: separation.state, sourceTrackId: separation.source_track_id,
      creatorId: separation.creator_id, creatorName: separation.creator.display_name,
      manifest: separation.manifest, sourceChecksum: separation.source_checksum,
      uploadedRoles: separation.parts.map(&:role), createdAt: separation.created_at }
  end

  def track(track)
    { id: track.id, position: track.position, timelineVisible: track.timeline_visible, removedAt: track.removed_at, name: track.name, origin: track.origin, instrument: track.instrument,
      importMetadata: track.import_metadata, creatorId: track.creator_id, creatorName: track.creator&.display_name, separationId: track.separation_id, sourceRole: track.source_role, presetId: track.preset_id, presetName: track.preset&.name, factoryPreset: track.factory_preset,
      recording: track.recording, recordingVersionId: track.recording_version_id, previousRecordingVersionId: track.recording&.dig("previousVersionId"), presetSnapshot: track.preset_snapshot, snapshotId: track.snapshot_id,
      volume: track.volume, pan: track.pan, mute: track.mute, solo: track.solo, inputMonitoring: track.input_monitoring,
      waveform: track.waveform_peaks && { peaks: track.waveform_peaks, duration: track.separation.manifest["frames"].to_f / 44100 },
      audio: audio(track), updatedAt: track.updated_at }
  end



  # A track as a member hears it: their own mix over the shared one, which
  # stays in sharedMix so the interface can go back to it.
  def own_mix(track_json, mix)
    shared = track_json.slice(*TrackMix::ATTRIBUTES.map(&:to_sym))
    track_json.merge(mix.apply_to(shared), sharedMix: shared)
  end

  def share(share)
    { id: share.id, userId: share.user_id, email: share.user.email, name: share.user.display_name, role: share.role }
  end

  # An invitation to an email with no account yet: listed with the shares, pending.
  def invitation(invitation)
    { id: invitation.id, email: invitation.email, role: invitation.role, pending: true }
  end

  def tablature(tab)
    return nil unless tab&.file&.attached?

    {
      id: tab.id,
      fileName: tab.file_name,
      sha256: tab.sha256,
      title: tab.title,
      barCount: tab.bar_count,
      synced: tab.synced?,
      visibleTrackIndices: tab.visible_track_indices || [],
      viewState: tab.view_state || {},
      alignment: tab.alignment_json,
      fileUrl: Rails.application.routes.url_helpers.file_api_project_tablature_path(tab.project_id, v: tab.sha256),
      updatedAt: tab.updated_at,
    }
  end

  private
    def audio(track)
      return unless track.audio.attached?

      # The checksum versions the URL: the audio is cached privately, and a replaced file must not be served from the cache.
      { filename: track.audio.filename.to_s, contentType: track.audio.content_type, byteSize: track.audio.byte_size,
        checksum: track.audio.checksum, url: Rails.application.routes.url_helpers.audio_api_project_track_path(track.project_id, track, v: track.audio.checksum) }
    end
end
