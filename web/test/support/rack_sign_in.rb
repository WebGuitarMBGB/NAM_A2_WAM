# Saving presets needs an account on the online rack: system tests that save
# open the rack signed in, through the real magic-link page.
module RackSignIn
  def open_rack_signed_in(email, wait: 40)
    visit confirm_sign_in_path(token: SignInToken.issue!(email:).token)
    confirm_sign_in
    assert_current_path "/rack/", wait: 10
    wait_for_rack(wait:)
    within("#accountPanel") { assert_text email, wait: 10 }
    click_on "Not now" if page.has_css?("dialog[open]", text: "Import", wait: 1)
  end

  # Submits the magic-link page; a first sign-in also gives a name.
  def confirm_sign_in(first_name: "Test", last_name: "Player")
    find("#confirm-sign-in")
    if page.has_field?("First name", wait: 0)
      fill_in "First name", with: first_name
      fill_in "Last name", with: last_name
      click_on "Create account"
    else
      click_on "Sign in"
    end
  end
end
