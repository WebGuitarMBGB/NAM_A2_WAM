require "test_helper"
require "kamal"

class DeployTest < ActiveSupport::TestCase
  setup do
    @environment = ENV.to_h
    ENV.update(
      "FRETWORK_SERVER" => "192.0.2.10",
      "FRETWORK_SSH_USER" => "deploy",
      "FRETWORK_SSH_PORT" => "2222",
      "FRETWORK_ARCH" => "arm64",
      "APP_HOST" => "rack.example.com",
      "MAIL_FROM" => "Fretwork: Studio <no-reply@rack.example.com>",
      "SMTP_ADDRESS" => "smtp.example.com",
      "LITESTREAM_REPLICA_BUCKET" => nil,
      "APP_HOST_ALIASES" => nil,
      "R2_BUCKET" => nil,
      "YOUTUBE_IMPORT_ENABLED" => nil,
      "GITHUB_ACTIONS" => nil,
      "KAMAL_ENV_FILE" => Rails.root.join("tmp/no-such-deploy.env").to_s
    )
  end

  teardown { ENV.replace(@environment) }

  test "deploys one SQLite web role behind HTTPS using the configured Netcup target" do
    config = deployment_config
    assert_equal ["192.0.2.10"], config.all_hosts
    assert_equal "deploy", config.ssh.options.fetch(:user)
    assert_equal 2222, config.ssh.options.fetch(:port)
    assert config.proxy.ssl?
    assert_equal [config.env.clear.fetch("APP_HOST")], config.proxy.hosts
    assert_equal 80, config.proxy.app_port
    assert_equal "/up", config.proxy.proxy_config.dig("healthcheck", "path")
    assert_includes config.volume_args, "web_storage:/rails/storage"
    assert_equal "arm64", config.builder.to_h.fetch("arch")
    assert_equal ".", config.builder.to_h.fetch("context")
    assert_equal ENV.fetch("MAIL_FROM"), config.env.clear.fetch("MAIL_FROM")
    assert config.env.clear.fetch("SOLID_QUEUE_IN_PUMA")
    assert_equal %w[RAILS_MASTER_KEY SMTP_USERNAME SMTP_PASSWORD], config.env.secret_keys
    assert_not config.env.clear.key?("LITESTREAM_REPLICA_BUCKET")
    assert_not config.env.clear.key?("APP_HOST_ALIASES")
    assert_not config.env.clear.key?("R2_BUCKET")
    assert_equal "true", config.env.clear.fetch("YOUTUBE_IMPORT_ENABLED")
  end

  test "enables replication with the configured bucket and scoped credentials" do
    ENV.update(
      "LITESTREAM_REPLICA_BUCKET" => "fretwork-backups",
      "LITESTREAM_REPLICA_ENDPOINT" => "https://s3.example.com",
      "LITESTREAM_REPLICA_REGION" => "eu-central-1"
    )
    config = deployment_config

    assert_equal "fretwork-backups", config.env.clear.fetch("LITESTREAM_REPLICA_BUCKET")
    assert_equal "https://s3.example.com", config.env.clear.fetch("LITESTREAM_REPLICA_ENDPOINT")
    assert_equal "eu-central-1", config.env.clear.fetch("LITESTREAM_REPLICA_REGION")
    assert_includes config.env.secret_keys, "LITESTREAM_ACCESS_KEY_ID"
    assert_includes config.env.secret_keys, "LITESTREAM_SECRET_ACCESS_KEY"
  end

  test "serves host aliases from the same certificate and passes them to Rails" do
    ENV["APP_HOST_ALIASES"] = " www.rack.example.com , "
    config = deployment_config

    assert_equal %w[rack.example.com www.rack.example.com], config.proxy.hosts
    assert_equal "www.rack.example.com", config.env.clear.fetch("APP_HOST_ALIASES")
  end

  test "stores Active Storage on R2 with the bucket in clear and the keys as secrets" do
    ENV.update("R2_BUCKET" => "fretwork-storage", "R2_ENDPOINT" => "https://account.eu.r2.cloudflarestorage.com")
    config = deployment_config

    assert_equal "fretwork-storage", config.env.clear.fetch("R2_BUCKET")
    assert_equal "https://account.eu.r2.cloudflarestorage.com", config.env.clear.fetch("R2_ENDPOINT")
    assert_includes config.env.secret_keys, "R2_ACCESS_KEY_ID"
    assert_includes config.env.secret_keys, "R2_SECRET_ACCESS_KEY"
  end

  test "passes the YouTube import switch to the app" do
    ENV["YOUTUBE_IMPORT_ENABLED"] = "false"
    assert_equal "false", deployment_config.env.clear.fetch("YOUTUBE_IMPORT_ENABLED")
  end

  test "caches Docker layers in GitHub Actions only" do
    assert_nil deployment_config.builder.to_h["cache"]
    ENV["GITHUB_ACTIONS"] = "true"
    assert_equal({ "type" => "gha" }, deployment_config.builder.to_h["cache"])
  end

  test "treats blank variables, as GitHub Actions passes undefined ones, as unset" do
    ENV.update("SMTP_PORT" => "", "APP_HOST_ALIASES" => "", "R2_BUCKET" => "", "LITESTREAM_REPLICA_BUCKET" => " ")
    config = deployment_config

    assert_equal 587, config.env.clear.fetch("SMTP_PORT")
    assert_equal [ "rack.example.com" ], config.proxy.hosts
    assert_not config.env.clear.key?("R2_BUCKET")
    assert_not config.env.clear.key?("LITESTREAM_REPLICA_BUCKET")

    ENV["APP_HOST"] = ""
    error = assert_raises(KeyError) { deployment_config }
    assert_match "APP_HOST is not set", error.message
  end

  test "reads unset settings and secrets from the env file without overriding the shell" do
    Tempfile.create([ "deploy", ".env" ]) do |file|
      file.write(<<~ENV)
        FRETWORK_SERVER=203.0.113.7
        APP_HOST=from-file.example.com
        SMTP_USERNAME=file-login
        SMTP_PASSWORD=file-key
      ENV
      file.flush
      ENV.delete("FRETWORK_SERVER")
      ENV.update("KAMAL_ENV_FILE" => file.path, "SMTP_USERNAME" => nil, "SMTP_PASSWORD" => nil, "RAILS_MASTER_KEY" => "test-key")
      config = deployment_config

      assert_equal [ "203.0.113.7" ], config.all_hosts
      assert_equal "rack.example.com", config.env.clear.fetch("APP_HOST")
      assert_equal "file-login", config.secrets["SMTP_USERNAME"]
      assert_equal "file-key", config.secrets["SMTP_PASSWORD"]
    end
  end

  private

  def deployment_config
    raw = Kamal::Configuration.load_raw_config(config_file: Rails.root.join("config/deploy.yml"))
    Kamal::Configuration.new(raw)
  end
end
