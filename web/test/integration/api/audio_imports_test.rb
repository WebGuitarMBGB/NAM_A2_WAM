require "test_helper"
# YouTube imports: the server never downloads. Users granted users.youtube_import
# start an import; the audio comes from their machine and AudioImportPublisher
# publishes it.
class Api::AudioImportsTest < ActionDispatch::IntegrationTest
  setup do
    users(:alice).update!(youtube_import: true)
    sign_in_as users(:alice)
  end

  def publish(record, metadata)
    AudioImportPublisher.new(record).publish(file_fixture("studio-mix.mp3").to_s, metadata, filename: "youtube-test.mp3", content_type: "audio/mpeg")
  end

  test "canonical single video URLs only" do
    assert_equal "https://www.youtube.com/watch?v=9rPbKNMjuzI",AudioImport.youtube_url("https://youtu.be/9rPbKNMjuzI?t=3")
    %w[http://youtu.be/9rPbKNMjuzI https://evil.test/watch?v=9rPbKNMjuzI https://youtube.com@evil.test/watch?v=9rPbKNMjuzI https://youtube.com/playlist?list=abc https://youtube.com/watch?v=../../etc https://youtu.be:444/9rPbKNMjuzI].each do |url|
      assert_raises(ArgumentError) { AudioImport.youtube_url(url) }
    end
  end

  test "only users granted users.youtube_import may start an import" do
    users(:alice).update!(youtube_import: false)
    get "/api/audio_imports/capabilities";assert_equal false,response.parsed_body["available"]
    assert_no_difference("AudioImport.count") {post "/api/audio_imports",params:{url:"https://youtu.be/9rPbKNMjuzI"},as: :json;assert_response :forbidden}
    users(:alice).update!(youtube_import: true)
    get "/api/audio_imports/capabilities";assert_equal [true,1800,100.megabytes],response.parsed_body.values_at("available","maxDuration","maxBytes")
  end

  test "authenticated import is private, cancellable, recovered on reconnect and not duplicated while active" do
    post "/api/audio_imports",params:{url:"https://youtu.be/9rPbKNMjuzI"},as: :json;assert_response :accepted
    id=response.parsed_body["id"]
    assert_equal "waiting",response.parsed_body["state"]
    assert_match(/\A\w{24}\z/,response.parsed_body["uploadToken"])
    assert_no_difference("AudioImport.count") {post "/api/audio_imports",params:{url:"https://youtu.be/9rPbKNMjuzI"},as: :json;assert_response :unprocessable_content}
    get "/api/audio_imports";assert_equal id,response.parsed_body.first["id"]
    sign_in_as users(:bob)
    get "/api/audio_imports/#{id}";assert_response :not_found
    delete "/api/audio_imports/#{id}";assert_response :not_found
    sign_in_as users(:alice)
    delete "/api/audio_imports/#{id}";assert_response :success;assert_equal "cancelled",response.parsed_body["state"]
    assert_no_difference("Project.count") {publish(AudioImport.find(id),{"title"=>"Late"})}
  end

  test "stale imports report an explicit error" do
    record=users(:alice).audio_imports.create!(url:"https://youtu.be/9rPbKNMjuzI",updated_at:30.minutes.ago)
    get "/api/audio_imports";assert_equal "error",record.reload.state
  end

  test "publishing creates a private original with provenance and cannot be repeated" do
    record=users(:alice).audio_imports.create!(url:"https://www.youtube.com/watch?v=9rPbKNMjuzI")
    assert_difference("Project.count",1) {publish(record,{"kind"=>"youtube","videoId"=>"9rPbKNMjuzI","title"=>"Test music","url"=>record.url})}
    assert_equal "ready",record.reload.state
    track=Project.find(record.project_id).tracks.first
    assert_equal [120,"default"],Project.find(record.project_id).values_at(:bpm,:bpm_source)
    assert_equal "original",track.origin;assert_equal "youtube",track.import_metadata["kind"];assert track.audio.attached?
    assert_equal users(:alice),track.creator
    assert_no_difference("Track.count") {publish(record,{"title"=>"Again"})}
    get "/api/projects/#{record.project_id}";assert_response :success
    sign_in_as users(:bob);get "/api/projects/#{record.project_id}";assert_response :not_found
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

  test "quota failure and cancellation before publication leave no project nor blob" do
    storage=Separation.method(:storage_bytes)
    Separation.define_singleton_method(:storage_bytes) { |*| Separation::USER_QUOTA }
    record=users(:alice).audio_imports.create!(url:"https://www.youtube.com/watch?v=9rPbKNMjuzI")
    assert_no_difference(["Project.count","ActiveStorage::Blob.count"]) {publish(record,{"title"=>"Quota test"})}
    assert_equal "error",record.reload.state;assert_match(/quota/,record.message)
    Separation.define_singleton_method(:storage_bytes,storage);storage=nil
    record=users(:alice).audio_imports.create!(url:"https://www.youtube.com/watch?v=9rPbKNMjuzI",state:"cancelled")
    assert_no_difference(["Project.count","ActiveStorage::Blob.count"]) {publish(record,{"title"=>"Cancelled test"})}
    assert_equal "cancelled",record.reload.state
  ensure
    Separation.define_singleton_method(:storage_bytes,storage) if storage
  end

  test "YouTube append remembers its destination and never hides existing project tracks" do
    project=projects(:alice_song)
    post "/api/audio_imports",params:{url:"https://youtu.be/9rPbKNMjuzI",projectId:project.id},as: :json
    assert_response :accepted
    record=AudioImport.find(response.parsed_body["id"])
    assert_equal project.id,record.destination["projectId"]
    before=project.tracks.count
    assert_no_difference("Project.count") {publish(record,{"kind"=>"youtube","videoId"=>"9rPbKNMjuzI","title"=>"New clip"})}
    assert_equal "ready",record.reload.state
    assert_equal project.id,record.project_id
    assert_equal before+1,project.tracks.count
    imported=project.tracks.find(record.metadata["sourceTrackId"])
    assert_equal "New clip",imported.name
    assert imported.timeline_visible
    assert_equal imported.id,record.snapshot[:sourceTrackId]
    record.update!(state:"cancelled")
    post "/api/audio_imports",params:{url:"https://youtu.be/9rPbKNMjuzI",projectId:projects(:bob_jam).id},as: :json
    assert_response :not_found
  end

  test "a YouTube import from Play becomes a private Play backing track, without a Studio project" do
    post "/api/audio_imports",params:{url:"https://youtu.be/9rPbKNMjuzI",target:"play",projectId:"",name:""},as: :json
    assert_response :accepted
    record=AudioImport.find(response.parsed_body["id"])
    assert_equal({"target"=>"play","projectId"=>"","name"=>""},record.destination)
    metadata={"kind"=>"youtube","videoId"=>"9rPbKNMjuzI","title"=>"Play clip","duration"=>3.2,"url"=>record.url}
    assert_no_difference(["Project.count","Track.count"]) { assert_difference("BackingTrack.count",1) {publish(record,metadata)} }
    track=users(:alice).backing_tracks.last
    assert_equal ["youtube","Play clip",3.2,"9rPbKNMjuzI"],[track.source,track.name,track.duration,track.import_metadata["videoId"]]
    assert_equal ["ready","upload-#{track.id}","play"],record.reload.snapshot.values_at(:state,:backingTrackId,:target)
    assert_nil record.project_id
    get "/api/backing_tracks"
    entry=response.parsed_body.find { |item| item["id"]=="upload-#{track.id}" }
    assert_equal ["youtube","9rPbKNMjuzI",true],entry.values_at("origin","videoId","editable")
    assert_no_difference("BackingTrack.count") {publish(record,metadata)}
    sign_in_as users(:bob);get "/api/backing_tracks";assert_empty response.parsed_body
  end

  test "Play YouTube imports count Play backing tracks in the account quota" do
    storage=BackingTrack.method(:storage_bytes)
    BackingTrack.define_singleton_method(:storage_bytes) { |*| Separation::USER_QUOTA }
    record=users(:alice).audio_imports.create!(url:"https://youtu.be/9rPbKNMjuzI",destination:{"target"=>"play"})
    assert_no_difference(["BackingTrack.count","ActiveStorage::Blob.count"]) {publish(record,{"title"=>"Too much"})}
    assert_equal "error",record.reload.state;assert_match(/quota/,record.message)
  ensure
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
    assert_no_difference(["Project.count","Track.count"]) {publish(record,{"title"=>"Clip"})}
    assert_equal "error",record.reload.state
    assert_match(/Destination project/,record.message)
  end
end
