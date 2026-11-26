require "test_helper"

class StorageMigrationTest < ActiveSupport::TestCase
  setup do
    @target_root = Dir.mktmpdir("storage-target")
    @services = {
      "test" => ActiveStorage::Blob.services.fetch(:test),
      "r2" => ActiveStorage::Service::DiskService.new(root: @target_root).tap { |service| service.name = "r2" }
    }
  end

  teardown { FileUtils.rm_rf(@target_root) }

  test "copies each blob with its checksum, repoints it and keeps the source file" do
    blob = upload("riff.wav", "RIFF audio bytes")

    result = StorageMigration.new(from: :test, to: :r2, services: @services).run

    assert_equal 1, result.copied
    assert_empty result.missing
    assert_equal "r2", blob.reload.service_name
    assert_equal "RIFF audio bytes", @services["r2"].download(blob.key)
    assert @services["test"].exist?(blob.key)
  end

  test "a rerun leaves migrated blobs alone" do
    upload("riff.wav", "RIFF audio bytes")
    StorageMigration.new(from: :test, to: :r2, services: @services).run

    assert_equal 0, StorageMigration.new(from: :test, to: :r2, services: @services).run.copied
  end

  test "reports a blob whose source file is missing and leaves it on the source service" do
    blob = upload("lost.wav", "gone")
    @services["test"].delete(blob.key)

    result = StorageMigration.new(from: :test, to: :r2, services: @services, logger: Logger.new(nil)).run

    assert_equal [ blob.id ], result.missing
    assert_equal "test", blob.reload.service_name
  end

  test "refuses a corrupted source file and leaves the blob on the source service" do
    blob = upload("bad.wav", "original")
    @services["test"].upload(blob.key, StringIO.new("tampered"))

    assert_raises(ActiveStorage::IntegrityError) do
      StorageMigration.new(from: :test, to: :r2, services: @services).run
    end
    assert_equal "test", blob.reload.service_name
  end

  private

  def upload(filename, content)
    ActiveStorage::Blob.create_and_upload!(io: StringIO.new(content), filename: filename, content_type: "audio/wav")
  end
end
