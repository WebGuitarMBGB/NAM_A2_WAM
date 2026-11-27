require "test_helper"

# .github/workflows/deploy.yml deploys production when the www branch moves.
class DeployWorkflowTest < ActiveSupport::TestCase
  REPO = Rails.root.join("..")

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

  test "needs only the master key and the SSH access as secrets" do
    workflow = File.read(REPO.join(".github/workflows/deploy.yml"))
    assert_equal %w[RAILS_MASTER_KEY SSH_KNOWN_HOSTS SSH_PRIVATE_KEY], workflow.scan(/secrets\.([A-Z0-9_]+)/).flatten.uniq.sort
    assert_empty workflow.scan(/vars\.[A-Z0-9_]+/), "deploy settings belong in config/deploy.yml"
    deploy = @steps.find { |step| step["run"].to_s.include?("bin/kamal deploy") }
    assert_nil deploy["env"], "Kamal reads its secrets from the Rails credentials"
  end

  test "bin/github-deploy-setup stores exactly the secrets the workflow reads" do
    script = File.read(Rails.root.join("bin/github-deploy-setup"))
    workflow = File.read(REPO.join(".github/workflows/deploy.yml"))
    assert_equal workflow.scan(/secrets\.([A-Z0-9_]+)/).flatten.uniq.sort, script[/^SECRETS=\(([^)]*)\)/, 1].split.sort
  end

  test "builds from third-party sources pinned to full commits" do
    script = File.read(REPO.join("tools/fetch-third-party.sh"))
    commits = script.scan(/^[A-Z_]+_COMMIT=(\S+)$/).flatten
    assert_equal 2, commits.size
    commits.each { |commit| assert_match(/\A\h{40}\z/, commit) }
    assert @steps.any? { |step| step["run"] == "tools/fetch-third-party.sh" }
  end
end
