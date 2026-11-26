require "test_helper"
class Api::AudioImportsTest < ActionDispatch::IntegrationTest
  include ActiveJob::TestHelper
  setup do
    sign_in_as users(:alice)
    @available=YoutubeDownloader.method(:available?)
    YoutubeDownloader.define_singleton_method(:available?) { true }
  end
  teardown { YoutubeDownloader.define_singleton_method(:available?,@available) }
  test "canonical single video URLs only" do
    assert_equal "https://www.youtube.com/watch?v=9rPbKNMjuzI",AudioImport.youtube_url("https://youtu.be/9rPbKNMjuzI?t=3")
    %w[http://youtu.be/9rPbKNMjuzI https://evil.test/watch?v=9rPbKNMjuzI https://youtube.com@evil.test/watch?v=9rPbKNMjuzI https://youtube.com/playlist?list=abc https://youtube.com/watch?v=../../etc https://youtu.be:444/9rPbKNMjuzI].each do |url|
      assert_raises(ArgumentError) { AudioImport.youtube_url(url) }
    end
  end
  test "authenticated queued job is private, cancellable, recovered on reconnect and not duplicated while active" do
    assert_enqueued_with(job:YoutubeImportJob) {post "/api/audio_imports",params:{url:"https://youtu.be/9rPbKNMjuzI"},as: :json;assert_response :accepted}
    id=response.parsed_body["id"]
    assert_equal "queued",response.parsed_body["state"]
    assert_no_difference("AudioImport.count") {post "/api/audio_imports",params:{url:"https://youtu.be/9rPbKNMjuzI"},as: :json;assert_response :unprocessable_content}
    get "/api/audio_imports";assert_equal id,response.parsed_body.first["id"]
    sign_in_as users(:bob)
    get "/api/audio_imports/#{id}";assert_response :not_found
    delete "/api/audio_imports/#{id}";assert_response :not_found
    sign_in_as users(:alice)
    delete "/api/audio_imports/#{id}";assert_response :success;assert_equal "cancelled",response.parsed_body["state"]
    assert_no_difference("Project.count") {YoutubeImportJob.perform_now(id)}
    get "/api/audio_imports/capabilities";assert_equal true,response.parsed_body["available"]
  end
  test "unavailable service and stale tasks report explicit errors" do
    YoutubeDownloader.define_singleton_method(:available?) { false }
    post "/api/audio_imports",params:{url:"https://youtu.be/9rPbKNMjuzI"},as: :json;assert_response :service_unavailable
    record=users(:alice).audio_imports.create!(url:"https://youtu.be/9rPbKNMjuzI",updated_at:30.minutes.ago)
    get "/api/audio_imports";assert_equal "error",record.reload.state
  end
  test "the production switch reports YouTube unavailable and refuses new imports" do
    YoutubeDownloader.define_singleton_method(:available?,@available)
    environment=ENV.to_h;ENV["YOUTUBE_IMPORT_ENABLED"]="false"
    get "/api/audio_imports/capabilities";assert_equal false,response.parsed_body["available"]
    assert_no_difference("AudioImport.count") {post "/api/audio_imports",params:{url:"https://youtu.be/9rPbKNMjuzI"},as: :json;assert_response :service_unavailable}
  ensure
    ENV.replace(environment) if environment
  end
  test "job publishes a private original with provenance and re-execution cannot duplicate it" do
    record=users(:alice).audio_imports.create!(url:"https://www.youtube.com/watch?v=9rPbKNMjuzI")
    download=YoutubeDownloader.instance_method(:download)
    source=file_fixture("studio-mix.mp3").to_s
    YoutubeDownloader.define_method(:download) { [source,{"kind"=>"youtube","videoId"=>"9rPbKNMjuzI","title"=>"Test music","url"=>@record.url}] }
    assert_difference("Project.count",1) {YoutubeImportJob.perform_now(record.id)}
    assert_equal "ready",record.reload.state
    track=Project.find(record.project_id).tracks.first
    assert_equal [120,"default"],Project.find(record.project_id).values_at(:bpm,:bpm_source)
    assert_equal "original",track.origin;assert_equal "youtube",track.import_metadata["kind"];assert track.audio.attached?
    assert_equal users(:alice),track.creator
    assert_no_difference("Track.count") {YoutubeImportJob.perform_now(record.id)}
    get "/api/projects/#{record.project_id}";assert_response :success
    sign_in_as users(:bob);get "/api/projects/#{record.project_id}";assert_response :not_found
  ensure
    YoutubeDownloader.define_method(:download,download) if download
  end
  test "downloader failure creates no project and failed job can be seen without polling forever" do
    record=users(:alice).audio_imports.create!(url:"https://www.youtube.com/watch?v=9rPbKNMjuzI")
    download=YoutubeDownloader.instance_method(:download)
    YoutubeDownloader.define_method(:download) {raise "Video unavailable"}
    assert_no_difference(["Project.count","ActiveStorage::Blob.count"]) {YoutubeImportJob.perform_now(record.id)}
    assert_equal "error",record.reload.state;assert_equal "Video unavailable",record.message
  ensure
    YoutubeDownloader.define_method(:download,download) if download
  end
  test "audio import and Tone transfer writes require CSRF tokens" do
    with_forgery_protection do
      get "/rack/"
      token=css_select("meta[name=csrf-token]").first["content"]
      sign_in_token=SignInToken.issue!(email:"alice@example.com").token
      post confirm_sign_in_path,params:{token:sign_in_token},headers:{"X-CSRF-Token"=>token}
      assert_response :success
      ["/api/audio_imports","/api/projects/from_backing"].each do |path|
        post path,params:{url:"https://youtu.be/9rPbKNMjuzI"},as: :json
        assert_response :unprocessable_content
        assert_equal "Invalid CSRF token",response.parsed_body["error"]
      end
    end
  end

  test "quota failure and cancellation before publication clean temporary files without creating a project" do
    download=YoutubeDownloader.instance_method(:download)
    storage=Separation.method(:storage_bytes)
    source=file_fixture("studio-mix.mp3").to_s
    paths=[]
    YoutubeDownloader.define_method(:download) do
      path=File.join(@directory,"audio.mp3");FileUtils.cp(source,path);paths << @directory
      [path,{"kind"=>"youtube","videoId"=>"9rPbKNMjuzI","title"=>"Quota test"}]
    end
    Separation.define_singleton_method(:storage_bytes) { |*| Separation::USER_QUOTA }
    record=users(:alice).audio_imports.create!(url:"https://www.youtube.com/watch?v=9rPbKNMjuzI")
    assert_no_difference(["Project.count","ActiveStorage::Blob.count"]) {YoutubeImportJob.perform_now(record.id)}
    assert_equal "error",record.reload.state;assert_match(/quota/,record.message)
    assert paths.none? { |path| File.exist?(path) }
    YoutubeDownloader.define_method(:download) do
      @record.update!(state:"cancelled")
      [source,{"kind"=>"youtube","videoId"=>"9rPbKNMjuzI","title"=>"Cancelled test"}]
    end
    record=users(:alice).audio_imports.create!(url:"https://www.youtube.com/watch?v=9rPbKNMjuzI")
    assert_no_difference(["Project.count","ActiveStorage::Blob.count"]) {YoutubeImportJob.perform_now(record.id)}
    assert_equal "cancelled",record.reload.state
  ensure
    YoutubeDownloader.define_method(:download,download) if download
    Separation.define_singleton_method(:storage_bytes,storage) if storage
  end

  test "YouTube append remembers its destination and never hides existing project tracks" do
    project=projects(:alice_song)
    post "/api/audio_imports",params:{url:"https://youtu.be/9rPbKNMjuzI",projectId:project.id},as: :json
    assert_response :accepted
    record=AudioImport.find(response.parsed_body["id"])
    assert_equal project.id,record.destination["projectId"]
    download=YoutubeDownloader.instance_method(:download)
    source=file_fixture("studio-mix.mp3").to_s
    YoutubeDownloader.define_method(:download) { [source,{"kind"=>"youtube","videoId"=>"9rPbKNMjuzI","title"=>"New clip"}] }
    before=project.tracks.count
    assert_no_difference("Project.count") {YoutubeImportJob.perform_now(record.id)}
    assert_equal "ready",record.reload.state
    assert_equal project.id,record.project_id
    assert_equal before+1,project.tracks.count
    imported=project.tracks.find(record.metadata["sourceTrackId"])
    assert_equal "New clip",imported.name
    assert imported.timeline_visible
    assert_equal imported.id,record.snapshot[:sourceTrackId]
    post "/api/audio_imports",params:{url:"https://youtu.be/9rPbKNMjuzI",projectId:projects(:bob_jam).id},as: :json
    assert_response :not_found
  ensure
    YoutubeDownloader.define_method(:download,download) if download
  end

  test "a YouTube import from Play becomes a private Play backing track, without a Studio project" do
    post "/api/audio_imports",params:{url:"https://youtu.be/9rPbKNMjuzI",target:"play",projectId:"",name:""},as: :json
    assert_response :accepted
    record=AudioImport.find(response.parsed_body["id"])
    assert_equal({"target"=>"play","projectId"=>"","name"=>""},record.destination)
    download=YoutubeDownloader.instance_method(:download)
    source=file_fixture("studio-mix.mp3").to_s
    YoutubeDownloader.define_method(:download) { [source,{"kind"=>"youtube","videoId"=>"9rPbKNMjuzI","title"=>"Play clip","duration"=>3.2,"url"=>@record.url}] }
    assert_no_difference(["Project.count","Track.count"]) { assert_difference("BackingTrack.count",1) {YoutubeImportJob.perform_now(record.id)} }
    track=users(:alice).backing_tracks.last
    assert_equal ["youtube","Play clip",3.2,"9rPbKNMjuzI"],[track.source,track.name,track.duration,track.import_metadata["videoId"]]
    assert_equal ["ready","upload-#{track.id}","play"],record.reload.snapshot.values_at(:state,:backingTrackId,:target)
    assert_nil record.project_id
    get "/api/backing_tracks"
    entry=response.parsed_body.find { |item| item["id"]=="upload-#{track.id}" }
    assert_equal ["youtube","9rPbKNMjuzI",true],entry.values_at("origin","videoId","editable")
    assert_no_difference("BackingTrack.count") {YoutubeImportJob.perform_now(record.id)}
    sign_in_as users(:bob);get "/api/backing_tracks";assert_empty response.parsed_body
  ensure
    YoutubeDownloader.define_method(:download,download) if download
  end

  test "Play YouTube imports count Play backing tracks in the account quota" do
    download=YoutubeDownloader.instance_method(:download)
    storage=BackingTrack.method(:storage_bytes)
    source=file_fixture("studio-mix.mp3").to_s
    YoutubeDownloader.define_method(:download) { [source,{"kind"=>"youtube","videoId"=>"9rPbKNMjuzI","title"=>"Too much"}] }
    BackingTrack.define_singleton_method(:storage_bytes) { |*| Separation::USER_QUOTA }
    record=users(:alice).audio_imports.create!(url:"https://youtu.be/9rPbKNMjuzI",destination:{"target"=>"play"})
    assert_no_difference(["BackingTrack.count","ActiveStorage::Blob.count"]) {YoutubeImportJob.perform_now(record.id)}
    assert_equal "error",record.reload.state;assert_match(/quota/,record.message)
  ensure
    YoutubeDownloader.define_method(:download,download) if download
    BackingTrack.define_singleton_method(:storage_bytes,storage) if storage
  end

  test "only Play is accepted as an import target" do
    post "/api/audio_imports",params:{url:"https://youtu.be/9rPbKNMjuzI",target:"elsewhere"},as: :json
    assert_response :accepted
    assert_not AudioImport.find(response.parsed_body["id"]).destination.key?("target")
  end

  test "a deleted YouTube destination fails rather than creating a different project" do
    project=users(:alice).projects.create!(name:"Temporary",bpm:120)
    record=users(:alice).audio_imports.create!(url:"https://youtu.be/9rPbKNMjuzI",destination:{"projectId"=>project.id})
    project.destroy!
    download=YoutubeDownloader.instance_method(:download)
    source=file_fixture("studio-mix.mp3").to_s
    YoutubeDownloader.define_method(:download) { [source,{"title"=>"Clip"}] }
    assert_no_difference(["Project.count","Track.count"]) {YoutubeImportJob.perform_now(record.id)}
    assert_equal "error",record.reload.state
    assert_match(/Destination project/,record.message)
  ensure
    YoutubeDownloader.define_method(:download,download) if download
  end

end
