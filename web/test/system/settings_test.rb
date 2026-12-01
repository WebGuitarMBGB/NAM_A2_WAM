require "application_system_test_case"

# Settings (navigation gear): General, Audio, Recording, Studio, Account and
# Advanced, in that order (SETTINGS_ORDER in SettingsView.js).
class SettingsTest < ApplicationSystemTestCase
  include RackAssets

  setup do
    skip_unless_rack_built
    visit "/rack/"
    wait_for_rack
  end

  test "the gear opens General first and lists the sections in order" do
    find("#settingsButton").click
    within("dialog[open]", text: "Settings") do
      assert_equal ["General", "Audio", "Recording", "Studio", "Account", "Advanced"], all(".settings-nav-item").map(&:text)
      assert_text "Theme"
      click_on "Audio"
      assert_text "48,000 Hz"
      assert_text "Estimated output delay"
    end
  end

  test "Advanced keeps its session controls across openings" do
    find("#settingsButton").click
    within("dialog[open]", text: "Settings") do
      click_on "Advanced"
      click_on "Save WAM state"
      assert_text "serialized bytes"
      find("tl-icon-button[aria-label=Close]").click
    end
    assert_no_css "dialog[open]"
    find("#settingsButton").click
    within("dialog[open]", text: "Settings") do
      click_on "Advanced" unless page.has_text?("Save WAM state", wait: 0)
      assert_text "serialized bytes"
      click_on "Restore state"
      assert_link "WAM FX Registry Lab", href: "./fx-test/"
    end
  end
end
