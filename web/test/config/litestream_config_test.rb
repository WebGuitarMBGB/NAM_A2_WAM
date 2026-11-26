require "test_helper"
require "open3"

class LitestreamConfigTest < ActiveSupport::TestCase
  CONFIG = Rails.root.join("config/litestream.yml")

  test "replicates the application and queue databases with daily snapshots kept for 7 days" do
    dbs = YAML.load_file(CONFIG).fetch("dbs")

    assert_equal %w[storage/production.sqlite3 storage/production_queue.sqlite3], dbs.map { |db| db["path"] }
    dbs.flat_map { |db| db["replicas"] }.each do |replica|
      assert_equal "24h", replica["snapshot-interval"]
      assert_equal "168h", replica["retention"]
    end
  end

  test "the bundled Litestream binary accepts the configuration" do
    environment = {
      "LITESTREAM_REPLICA_BUCKET" => "backups", "LITESTREAM_REPLICA_ENDPOINT" => "https://r2.example.com",
      "LITESTREAM_REPLICA_REGION" => "auto", "LITESTREAM_ACCESS_KEY_ID" => "id", "LITESTREAM_SECRET_ACCESS_KEY" => "secret"
    }
    output, status = Open3.capture2e(environment, "bundle", "exec", "litestream", "databases", "-config", CONFIG.to_s)

    assert status.success?, output
    assert_includes output, "production_queue.sqlite3"
  end
end
