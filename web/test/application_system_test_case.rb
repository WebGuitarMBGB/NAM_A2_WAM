require "test_helper"

# The rack's buttons are <tl-button role="button"> custom elements: let
# click_on / assert_button find them by role.
Capybara.enable_aria_role = true

# Capybara 3.40 (the latest release) resets Chrome with
# Storage.clearDataForOrigin(origin: "*"), which Chrome 158 rejects as an
# invalid URL, failing every test in teardown. Clear the cookies of every
# origin instead; the setup below clears the app's storage itself.
module ChromeResetWithoutWildcardOrigin
  private
    def execute_cdp(cmd, params = {})
      return super unless cmd == "Storage.clearDataForOrigin" && params[:origin] == "*"

      super("Network.clearBrowserCookies")
    end
end
Capybara::Selenium::Driver::ChromeDriver.prepend(ChromeResetWithoutWildcardOrigin)

class ApplicationSystemTestCase < ActionDispatch::SystemTestCase
  # One Chrome at a time: past the 50-test threshold Rails starts a worker per
  # core, and a dozen audio engines at once time out loading presets. The
  # executor is global, so a run that includes system tests is serial;
  # PARALLEL_WORKERS still overrides it.
  parallelize(workers: 1)

  driven_by :selenium, using: :headless_chrome, screen_size: [ 1400, 1000 ] do |options|
    # No microphone prompt or real devices during tests.
    options.add_argument("--use-fake-ui-for-media-stream")
    options.add_argument("--use-fake-device-for-media-stream")
    options.add_argument("--autoplay-policy=no-user-gesture-required")
  end

  # Exercise real CSRF protection in the browser (the rack's account UI also
  # needs the csrf-token meta tag to enable itself).
  setup do
    @forgery_protection = ActionController::Base.allow_forgery_protection
    ActionController::Base.allow_forgery_protection = true
  end

  teardown { ActionController::Base.allow_forgery_protection = @forgery_protection }

  # Every test starts as a fresh guest: Capybara only clears the storage of
  # the window a test ends on, and the rack reopens the guest's last preset
  # (localStorage) and its unsaved rack (IndexedDB draft). /up is same-origin
  # and loads no rack. The script may wait 3 s for a pending deletion, longer
  # than Capybara's default async script timeout.
  setup do
    visit "/up"
    using_wait_time(5) { page.evaluate_async_script(<<~JS) }
      const done = arguments[0];
      localStorage.clear();
      // A deletion can stay pending while the previous rack page closes its
      // connections: do not let it time the test out.
      const remove = (name) => new Promise((resolve) => {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = request.onerror = request.onblocked = () => resolve();
        setTimeout(resolve, 3000);
      });
      Promise.all(['nam-a2-wam-presets', 'nam-a2-wam-draft'].map(remove)).then(() => done());
    JS
  end

  # Outcomes (preset saved, loaded…) are toasts at the bottom of the page.
  def assert_toast(text, **options)
    find("tl-toast", visible: :all).shadow_root.assert_selector(".toast", text:, **options)
  end

  def assert_no_toast(text)
    find("tl-toast", visible: :all).shadow_root.assert_no_selector(".toast", text:)
  end
end
