# Preview at /rails/mailers/sign_in_mailer in development.
class SignInMailerPreview < ActionMailer::Preview
  def sign_in
    SignInMailer.with(email: "alice@example.com", token: "preview").sign_in
  end
end
