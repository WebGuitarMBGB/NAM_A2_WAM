require "test_helper"
require "kamal"

# config/deploy.yml holds the production settings in clear; .kamal/secrets
# reads the secrets from the encrypted Rails credentials.
class DeployTest < ActiveSupport::TestCase
  setup do
    @github_actions = ENV["GITHUB_ACTIONS"]
    ENV.delete("GITHUB_ACTIONS")
  end

  teardown { ENV["GITHUB_ACTIONS"] = @github_actions }

  test "deploys one SQLite web role to fretwork.eu behind HTTPS" do
    config = deployment_config
    assert_equal [ "92.60.37.247" ], config.all_hosts
    assert_equal "root", config.ssh.options.fetch(:user)
    assert config.proxy.ssl?
    assert_equal %w[fretwork.eu www.fretwork.eu], config.proxy.hosts
    assert_equal 80, config.proxy.app_port
    assert_equal "/up", config.proxy.proxy_config.dig("healthcheck", "path")
    assert_includes config.volume_args, "web_storage:/rails/storage"
    assert_equal "amd64", config.builder.to_h.fetch("arch")
    assert_equal ".", config.builder.to_h.fetch("context")
  end

  test "passes the host, its aliases and the services to Rails in clear" do
    clear = deployment_config.env.clear
    assert_equal "fretwork.eu", clear.fetch("APP_HOST")
    assert_equal "www.fretwork.eu", clear.fetch("APP_HOST_ALIASES")
    assert_equal "Fretwork <no-reply@fretwork.eu>", clear.fetch("MAIL_FROM")
    assert clear.fetch("SOLID_QUEUE_IN_PUMA")
    assert_equal "false", clear.fetch("YOUTUBE_IMPORT_ENABLED")
    assert_equal "fretwork-storage-eu", clear.fetch("R2_BUCKET")
    assert_equal "fretwork-backups-eu", clear.fetch("LITESTREAM_REPLICA_BUCKET")
    [ "R2_ENDPOINT", "LITESTREAM_REPLICA_ENDPOINT" ].each do |name|
      assert_match %r{\Ahttps://\h+\.eu\.r2\.cloudflarestorage\.com\z}, clear.fetch(name)
    end
  end

  test "reads every secret from the Rails credentials, never from the environment" do
    secret_keys = deployment_config.env.secret_keys
    assert_equal %w[RAILS_MASTER_KEY SMTP_USERNAME SMTP_PASSWORD LITESTREAM_ACCESS_KEY_ID
      LITESTREAM_SECRET_ACCESS_KEY R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY], secret_keys

    lines = File.read(Rails.root.join(".kamal/secrets")).lines.grep(/\A[A-Z0-9_]+=/)
    sources = lines.to_h { |line| line.chomp.split("=", 2) }
    assert_equal secret_keys.sort, sources.keys.sort
    assert_equal "$(cat config/master.key)", sources.delete("RAILS_MASTER_KEY")
    sources.each_value { |source| assert_match(/\A\$\(bin\/rails credentials:fetch [a-z0-9_.]+\)\z/, source) }
  end

  test "caches Docker layers in GitHub Actions only" do
    assert_nil deployment_config.builder.to_h["cache"]
    ENV["GITHUB_ACTIONS"] = "true"
    assert_equal({ "type" => "gha" }, deployment_config.builder.to_h["cache"])
  end

  private

  def deployment_config
    raw = Kamal::Configuration.load_raw_config(config_file: Rails.root.join("config/deploy.yml"))
    Kamal::Configuration.new(raw)
  end
end
