require "test_helper"

# .github/workflows/deploy.yml deploys production when the www branch moves.
class DeployWorkflowTest < ActiveSupport::TestCase
  REPO = Rails.root.join("..")
  # Optional settings with a default in config/deploy.yml.
  OPTIONAL = %w[KAMAL_ENV_FILE FRETWORK_SSH_USER FRETWORK_SSH_PORT FRETWORK_ARCH SMTP_AUTHENTICATION GITHUB_ACTIONS].freeze

  setup do
    @workflow = YAML.load_file(REPO.join(".github/workflows/deploy.yml"))
    @job = @workflow.fetch("jobs").fetch("deploy")
    @steps = @job.fetch("steps")
  end

  test "deploys on a push to www, one run at a time, through the production environment" do
    triggers = @workflow.fetch(true) # YAML reads the "on" key as true
    assert_equal [ "www" ], triggers.dig("push", "branches")
    assert triggers.key?("workflow_dispatch")
    assert_equal({ "group" => "production", "cancel-in-progress" => false }, @workflow.fetch("concurrency"))
    assert_equal "production", @job.dig("environment", "name")
    assert_equal({ "contents" => "read" }, @workflow.fetch("permissions"))
  end

  test "runs both test suites before Kamal deploys" do
    commands = @steps.map { |step| step["run"].to_s }
    deploy = commands.index { |run| run.include?("bin/kamal deploy") }
    assert deploy, "the workflow deploys with Kamal"
    assert_operator commands.index("npm test"), :<, deploy
    assert_operator commands.index("bin/rails test"), :<, deploy
  end

  test "provides every setting that config/deploy.yml and .kamal/secrets read" do
    deploy_yml = File.read(Rails.root.join("config/deploy.yml"))
    read = deploy_yml.scan(/(?:setting|required)\.\("([A-Z0-9_]+)"/).flatten
    read += File.read(Rails.root.join(".kamal/secrets")).scan(/^\s*[A-Z0-9_]+=\$([A-Z0-9_]+)\s*$/).flatten
    provided = @steps.find { |step| step["run"].to_s.include?("bin/kamal deploy") }.fetch("env").keys
    missing = read.uniq - OPTIONAL - provided
    assert_empty missing, "add these to the Deploy with Kamal step"
  end

  test "bin/github-deploy-setup stores exactly the variables and secrets the workflow reads" do
    script = File.read(Rails.root.join("bin/github-deploy-setup"))
    list = ->(name) { script[/^#{name}=\(([^)]*)\)/m, 1].split }
    workflow = File.read(REPO.join(".github/workflows/deploy.yml"))

    assert_equal workflow.scan(/vars\.([A-Z0-9_]+)/).flatten.uniq.sort, list.("VARIABLES").sort
    assert_equal workflow.scan(/secrets\.([A-Z0-9_]+)/).flatten.uniq.sort,
      (list.("SECRETS") + %w[RAILS_MASTER_KEY SSH_PRIVATE_KEY SSH_KNOWN_HOSTS]).sort
  end

  test "keeps YouTube off when the repository variable is missing" do
    env = @steps.find { |step| step["run"].to_s.include?("bin/kamal deploy") }.fetch("env")
    assert_equal "${{ vars.YOUTUBE_IMPORT_ENABLED || 'false' }}", env.fetch("YOUTUBE_IMPORT_ENABLED")
  end

  test "builds from third-party sources pinned to full commits" do
    script = File.read(REPO.join("tools/fetch-third-party.sh"))
    commits = script.scan(/^[A-Z_]+_COMMIT=(\S+)$/).flatten
    assert_equal 2, commits.size
    commits.each { |commit| assert_match(/\A\h{40}\z/, commit) }
    assert @steps.any? { |step| step["run"] == "tools/fetch-third-party.sh" }
  end
end
