Rails.application.routes.draw do
  mount Rails::Hyperdrive::Engine => "/_hyperdrive" if Rails.env.development?
  get "up" => "rails/health#show", as: :rails_health_check

  # The rack page. /rack/index.html is the TONE3000 OAuth redirect URI
  # derived by public/rack/config.js, so it renders the same page.
  get "rack", to: "rack#show", as: :rack
  get "rack/index.html", to: "rack#show"
  root to: redirect("/rack/")

  # Passwordless sign-in (also sign-up).
  get "sign_in", to: "sign_ins#new", as: :new_sign_in
  post "sign_in", to: "sign_ins#create", as: :sign_in
  get "sign_in/sent", to: "sign_ins#sent", as: :sent_sign_in
  get "sign_in/confirm", to: "sign_ins#show", as: :confirm_sign_in
  post "sign_in/confirm", to: "sign_ins#confirm"
  delete "session", to: "sessions#destroy", as: :session

  get "api/me", to: "accounts#show", as: :api_me

  namespace :admin do
    root to: "users#index"
    resources :users, only: %i[index edit update]
  end

  namespace :api, defaults: { format: :json } do
    resources :audio_imports, only: %i[index create show destroy] do
      get :capabilities, on: :collection
      # The user's local script uploads the audio here (token, no session).
      resource :upload, only: :create, controller: :audio_import_uploads
    end
    resources :backing_tracks, only: %i[index create update destroy] do
      get :audio, on: :member
    end
    resources :presets, except: %i[new edit]
    resources :favorites, only: %i[index create destroy] do
      delete "", on: :collection, action: :destroy_by_ref
    end
    resource :preferences, only: %i[show update]
    resource :profile, only: :update
    resource :import, only: :create
    resources :projects, except: %i[new edit] do
      post :from_backing, on: :collection
      resources :mixes, only: :create, module: :projects
      resources :separations, only: %i[create destroy], module: :projects do
        put "parts/:role", on: :member, action: :upload, as: :part
        post :publish, on: :member
        patch :active, on: :collection, action: :activate
      end
      resources :tracks, only: %i[create update destroy], module: :projects do
        patch :visibility, on: :collection
        post :recording, on: :member
        patch :recording_version, on: :member
        patch :restore, on: :member
        patch :order, on: :collection, action: :reorder
        get :audio, on: :member, to: "track_audios#show"
        get :preset, on: :member, to: "track_presets#show"
        resource :mix, only: %i[update destroy], controller: "track_mixes"
      end
      resources :shares, only: %i[index create update destroy], module: :projects do
        delete :mine, on: :collection, action: :leave
      end
      resources :invitations, only: %i[update destroy], module: :projects
      resource :tablature, only: %i[update destroy], module: :projects do
        get :file, on: :member
      end
    end
  end
end
