require "test_helper"
require "open3"
require "tmpdir"

class RackSyncTest < ActiveSupport::TestCase
  test "rack-sync excludes only the root index.html so nested pages like fx-test/ are served" do
    rsync = File.read(Rails.root.join("bin/rack-sync"))[/^rsync .*$/]
    assert rsync, "bin/rack-sync must copy the distribution with rsync"
    options = rsync.split[1...-2]

    Dir.mktmpdir do |dir|
      source = File.join(dir, "dist/")
      target = File.join(dir, "rack/")
      FileUtils.mkdir_p(File.join(source, "fx-test"))
      File.write(File.join(source, "index.html"), "root")
      File.write(File.join(source, "fx-test/index.html"), "lab")

      _out, err, status = Open3.capture3("rsync", *options, source, target)
      assert status.success?, err
      assert_not File.exist?(File.join(target, "index.html"))
      assert File.exist?(File.join(target, "fx-test/index.html"))
    end
  end
end
