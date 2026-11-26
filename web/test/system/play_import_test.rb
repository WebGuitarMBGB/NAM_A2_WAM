require "application_system_test_case"

# Play's Import audio offers YouTube only when the server allows it
# (YOUTUBE_IMPORT_ENABLED). Turned off, it opens the file picker directly.
class PlayImportTest < ApplicationSystemTestCase
  include RackAssets

  setup do
    skip_unless_rack_built
    @previous = ENV["YOUTUBE_IMPORT_ENABLED"]
  end

  teardown { ENV["YOUTUBE_IMPORT_ENABLED"] = @previous }

  test "with YouTube on, Import audio offers the file and YouTube choices" do
    open_play youtube: nil
    find("#playImport").click
    assert_selector "dialog[open]", text: "Import from YouTube"
    assert_selector "dialog[open]", text: "Import from a file"
    assert_equal 0, file_picker_opens
  end

  test "with YouTube off, Import audio opens the file picker without a dialog" do
    open_play youtube: "false"
    find("#playImport").click
    assert_no_selector "dialog[open]", text: "Import from YouTube"
    assert_equal 1, file_picker_opens
  end

  private
    def open_play(youtube:)
      ENV["YOUTUBE_IMPORT_ENABLED"] = youtube
      visit "/rack/"
      wait_for_rack
      find("[data-nav=tone]").click
      assert_selector "#playImport:not([disabled])"
      # A real file picker cannot be observed: count clicks on file inputs instead.
      page.execute_script(<<~JS)
        window.filePickerOpens = 0;
        const click = HTMLInputElement.prototype.click;
        HTMLInputElement.prototype.click = function() { if (this.type === "file") window.filePickerOpens++; else click.call(this); };
      JS
    end

    def file_picker_opens = page.evaluate_script("window.filePickerOpens")
end
