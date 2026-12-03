require "digest"

# Persists a Guitar Pro file + optional alignment map with a Studio project (TA6).
# Only the project owner can upload, update, or delete the tablature; any member
# with project access can fetch the GP file to view/play along with it.
class Api::Projects::TablaturesController < Api::BaseController
  include ProjectAccess
  include ActiveStorage::Streaming

  def update
    project = owned_project
    tablature = project.tablature || project.build_tablature

    uploaded = params[:file]
    if uploaded.respond_to?(:read)
      raw = uploaded.read
      uploaded.rewind if uploaded.respond_to?(:rewind)
      if raw.bytesize > ProjectTablature::MAX_FILE_BYTES
        return render json: { error: "Tablature file exceeds 10 MiB limit" }, status: :unprocessable_content
      end
      tablature.sha256 = Digest::SHA256.hexdigest(raw)
      tablature.file_name = (params[:fileName].presence || uploaded.original_filename.to_s).to_s.strip
      tablature.file.attach(
        io: StringIO.new(raw),
        filename: tablature.file_name,
        content_type: uploaded.content_type.presence || "application/octet-stream",
      )
    elsif !tablature.persisted?
      return render json: { error: "Guitar Pro file is required" }, status: :unprocessable_content
    end

    payload = request.content_type.to_s.include?("application/json") ? json_body : params
    tablature.title = payload[:title].to_s.slice(0, 200) if payload.key?(:title) || payload.key?("title")
    if payload.key?(:barCount) || payload.key?("barCount")
      tablature.bar_count = (payload[:barCount] || payload["barCount"]).to_i
    end
    if payload.key?(:visibleTrackIndices) || payload.key?("visibleTrackIndices")
      raw_indices = payload[:visibleTrackIndices] || payload["visibleTrackIndices"]
      parsed = raw_indices.is_a?(String) ? JSON.parse(raw_indices) : raw_indices
      tablature.visible_track_indices = Array(parsed).map(&:to_i).uniq
    end
    if payload.key?(:viewState) || payload.key?("viewState")
      raw_vs = payload[:viewState] || payload["viewState"]
      vs = raw_vs.is_a?(String) ? (raw_vs.blank? ? {} : JSON.parse(raw_vs)) : (raw_vs.is_a?(Hash) ? raw_vs : {})
      clean_vs = {}
      if vs["zoom"].present?
        z = vs["zoom"].to_f
        clean_vs["zoom"] = z if z >= 0.4 && z <= 2.5
      end
      clean_vs["expanded"] = ActiveModel::Type::Boolean.new.cast(vs["expanded"]) if vs.key?("expanded")
      if %w[Default ScoreTab Tab Score].include?(vs["staveProfile"].to_s)
        clean_vs["staveProfile"] = vs["staveProfile"].to_s
      end
      if %w[page ribbon].include?(vs["layoutMode"].to_s)
        clean_vs["layoutMode"] = vs["layoutMode"].to_s
      end
      if vs["dockHeight"].present?
        h = vs["dockHeight"].to_i
        clean_vs["dockHeight"] = h if h >= 150 && h <= 700
      end
      tablature.view_state = clean_vs
    end
    if payload.key?(:alignment) || payload.key?("alignment")
      raw_align = payload[:alignment]
      raw_align = payload["alignment"] if raw_align.nil? && payload.key?("alignment")
      if raw_align.blank? || raw_align == "null"
        tablature.alignment_json = nil
      else
        tablature.alignment_json = raw_align.is_a?(String) ? JSON.parse(raw_align) : raw_align
      end
    end

    if tablature.save
      render json: ProjectJson.tablature(tablature)
    else
      render json: { error: tablature.errors.full_messages.to_sentence }, status: :unprocessable_content
    end
  rescue JSON::ParserError
    render json: { error: "Invalid tablature metadata JSON" }, status: :unprocessable_content
  end

  def file
    tablature = visible_project.tablature
    return head :not_found unless tablature&.file&.attached?

    blob = tablature.file.blob
    response.headers["Content-Length"] = blob.byte_size.to_s
    response.headers["Cache-Control"] = "private, max-age=3600"
    send_blob_stream blob
  end

  def destroy
    owned_project.tablature&.destroy!
    head :no_content
  end
end
