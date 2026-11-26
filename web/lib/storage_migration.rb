# Copies Active Storage blobs from one service to another (the local disk to
# R2) and repoints each blob once its copy is verified. Source files are never
# deleted, and a rerun only handles the blobs still on the source service.
class StorageMigration
  Result = Struct.new(:copied, :missing, keyword_init: true)

  def initialize(from:, to:, services: ActiveStorage::Blob.services, logger: Rails.logger)
    @from = from.to_s
    @to = to.to_s
    raise ArgumentError, "source and target services are the same" if @from == @to

    @source = services.fetch(@from)
    @target = services.fetch(@to)
    @logger = logger
  end

  def run
    result = Result.new(copied: 0, missing: [])
    ActiveStorage::Blob.where(service_name: @from).find_each do |blob|
      unless @source.exist?(blob.key)
        result.missing << blob.id
        @logger.warn("storage:migrate blob #{blob.id} (#{blob.key}) is missing on #{@from}")
        next
      end

      copy(blob)
      blob.update_columns(service_name: @to)
      result.copied += 1
    end
    result
  end

  private

  # The target checks the MD5 checksum on upload (R2 rejects a mismatch).
  def copy(blob)
    @source.open(blob.key, checksum: blob.checksum) do |file|
      @target.upload(blob.key, file, checksum: blob.checksum, content_type: blob.content_type,
        filename: blob.filename, custom_metadata: blob.custom_metadata)
    end
  end
end
