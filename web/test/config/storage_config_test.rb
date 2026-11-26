require "test_helper"
require "aws-sdk-s3"

class StorageConfigTest < ActiveSupport::TestCase
  setup { @environment = ENV.to_h }
  teardown { ENV.replace(@environment) }

  test "the r2 service targets the configured private bucket with R2-compatible checksums" do
    ENV.update(
      "R2_BUCKET" => "fretwork-storage",
      "R2_ENDPOINT" => "https://account.eu.r2.cloudflarestorage.com",
      "R2_ACCESS_KEY_ID" => "key-id",
      "R2_SECRET_ACCESS_KEY" => "secret"
    )
    configurations = ActiveSupport::ConfigurationFile.parse(Rails.root.join("config/storage.yml"))
    service = ActiveStorage::Service.configure(:r2, configurations)
    config = service.client.client.config

    assert_kind_of ActiveStorage::Service::S3Service, service
    assert_equal "fretwork-storage", service.bucket.name
    assert_equal "https://account.eu.r2.cloudflarestorage.com", config.endpoint.to_s
    assert_equal "auto", config.region
    assert_equal "when_required", config.request_checksum_calculation
    assert_equal "when_required", config.response_checksum_validation
    assert_not service.public?
  end
end
