require "application_system_test_case"

class ProjectsTest < ApplicationSystemTestCase
  include RackAssets
  include RackSignIn

  setup do
    skip_unless_rack_built
  end

  test "creates, renames and saves a project" do
    open_rack_signed_in "carol@example.com"
    switch_to_projects
    assert_selector "#projectsEmptyTitle", text: "Create your first project"

    click_on "New project", match: :first
    within("dialog[open]") do
      fill_in "Project name", with: "Late night"
      fill_in "Tempo", with: "84"
      click_on "Create project"
    end
    assert_selector "#projectTitle", text: "Late night"
    assert_selector "#projectTimelineTempo", text: "84 BPM · 4/4"
    assert_no_selector "#projectSaveState", visible: :visible # saved: no badge

    find("#projectEdit").click
    within("dialog[open]") do
      fill_in "Project name", with: "Later night"
      fill_in "Tempo", with: "90"
      select "3/4", from: "Time signature"
      click_on "Apply"
    end
    # Apply saves at once: no Save project step, no unsaved badge.
    assert_no_selector "dialog[open]"
    assert_selector "#projectTitle", text: "Later night"
    assert_selector "#projectTimelineTempo", text: "90 BPM · 3/4"
    assert_no_selector "#projectSaveState", visible: :visible
    assert_equal [ "Later night", 90, "3/4" ], Project.last.values_at(:name, :bpm, :time_signature)

    switch_to_projects # a second click: the project list
    assert_selector "#studioHome tr", text: /Later night\s+You.*\s0\s+90/
  end

  test "imports an audio file as a new project" do
    open_rack_signed_in "carol@example.com"
    switch_to_projects
    import_audio "silence.wav"
    assert_selector "#projectTitle", text: "silence"
    assert_selector ".track-name", text: "silence"
    track = Project.last.tracks.sole
    assert_equal [ "other", "original", "silence.wav" ], [ track.instrument, track.origin, track.audio.filename.to_s ]
  end

  test "a project shared with me is read-only" do
    open_rack_signed_in "alice@example.com"
    switch_to_projects
    assert_selector "#studioHome tr", text: /Bob jam\s+Bob Durand/
    open_project "Bob jam"
    assert_selector "#projectKicker", text: /Shared by Bob Durand · 1 track/i, visible: :all
    assert_selector "#projectSaveState", text: /\ARead-only\z/i
    assert_no_selector "#projectEdit", visible: true
    assert_no_selector "#projectSave", visible: true
  end

  test "the link of the share email opens the shared project, after signing in too" do
    url = URI(ProjectShareMailer.with(share: project_shares(:bob_jam_with_alice)).shared.text_part.body.to_s[%r{http://\S+}])
    visit url.request_uri
    wait_for_rack(wait: 40)
    assert_selector "body[data-workspace=projects]"
    assert_equal "/rack/", page.evaluate_script("location.pathname + location.search")

    open_rack_signed_in "alice@example.com" # the magic link lands on /rack/
    assert_selector "body[data-workspace=projects]"
    assert_selector "#projectTitle", text: "Bob jam"
  end

  test "a shared viewer leaves the project" do
    open_rack_signed_in "alice@example.com"
    switch_to_projects
    assert_no_selector "#projectLeave", visible: true # Alice song is hers
    open_project "Bob jam"
    project_menu "Leave project"
    within("dialog[open]") do
      assert_text "“Bob jam” will no longer be listed for you. Bob Durand can share it with you again."
      click_on "Leave"
    end
    assert_text "You left “Bob jam”"
    assert_selector "#studioHome tr", text: "Alice song" # back to the project list
    assert_no_selector "#studioHome tr", text: "Bob jam"
    assert_not projects(:bob_jam).shares.exists?(user: users(:alice))
  end

  test "adds a track, mixes it, picks a preset and saves the project" do
    open_rack_signed_in "alice@example.com"
    switch_to_projects
    open_project "Alice song"
    assert_selector ".track-row", count: 2

    click_on "Add track"
    within("dialog[open]") do
      select "Bass", from: "Instrument"
      click_on "Add track"
    end
    assert_selector ".track-row.selected .track-name", text: "Bass 1"
    expand_rack_dock
    assert_selector "#presetTitle", text: "Bass 1" # the rack dock shows the selected track's sound
    assert_equal [ "personal", "bass", false ], Track.find_by(name: "Bass 1").then { |track| [ track.origin, track.instrument, track.audio.attached? ] }

    within(".track-row.selected") do
      find("button[aria-label='Mute Bass 1']").click
      find("input[aria-label='Volume for Bass 1']", visible: :all).execute_script("this.value = 60; this.dispatchEvent(new Event('input'))")
    end
    assert_selector "#presetSaveButton", text: "Apply to track" # the dock edits the track sound
    find("#presetSelect").find("option", text: "British Edge").select_option
    assert_selector "#presetMeta", text: "From “British Edge"
    find("#presetSaveButton:not([disabled])", text: "Apply to track").click
    assert_selector ".track-row.selected .track-name[aria-description*='Bass · British Edge']"
    assert_selector "#projectSaveState", text: /\AUnsaved changes\z/i

    click_on "Save project"
    within("dialog[open]") { click_on "Save project" } if page.has_css?("dialog[open]", text: "reusable Play preset", wait: 1)
    assert_no_selector "#projectSaveState", visible: :visible # saved: no badge
    track = Track.find_by(name: "Bass 1")
    assert_equal [ true, 60 ], track.values_at(:mute, :volume)
    assert track.preset_snapshot.present?, "the chosen sound is saved with the track"
  end

  test "input monitoring is for one guitar or bass track at a time" do
    open_rack_signed_in "alice@example.com"
    switch_to_projects
    open_project "Alice song"
    find("button[aria-label='Input monitoring Rhythm']").click
    assert_selector "button[aria-label='Input monitoring Rhythm'][aria-pressed=true]"
    assert_selector "button[aria-label='Input monitoring Drums'][disabled][aria-hidden]", visible: :all # keeps its place, unseen
    find(".track-row", text: "Drums").click
    assert_selector "#inspectorTrackMeta", text: "Drums", visible: :all
    assert_no_selector "#rackDockPlaceholder", visible: true # drums play as recorded: nothing to say about their sound
  end

  test "renames a track, changes its instrument and deletes it" do
    open_rack_signed_in "alice@example.com"
    switch_to_projects
    open_project "Alice song"
    edit_track "Rhythm"
    within("dialog[open]") do
      fill_in "Track name", with: "Lead vocal"
      select "Vocals", from: "Instrument"
      click_on "Apply"
    end
    assert_selector ".track-row.selected .track-name", text: "Lead vocal"
    click_on "Save project"
    assert_no_selector "#projectSaveState", visible: :visible # saved: no badge
    assert_equal [ "Lead vocal", "vocals", nil ], tracks(:alice_rhythm).reload.values_at(:name, :instrument, :preset_id)

    track_menu "Lead vocal", "Delete track"
    within("dialog[open]") { click_on "Delete" }
    assert_no_selector ".track-row", text: "Lead vocal"
    assert tracks(:alice_rhythm).reload.removed_at.present?, "deleted tracks stay restorable from Options"
  end

  test "the owner reorders tracks by dragging them or with the arrow keys" do
    open_rack_signed_in "alice@example.com"
    switch_to_projects
    open_project "Alice song"
    assert_equal %w[Rhythm Drums], all(".track-name").map(&:text)
    # Anywhere in the header that is not a control grabs the track; drop on the top half of Rhythm.
    find(".track-row", text: "Drums").find(".track-icon").drag_to(find(".track-row", text: "Rhythm").find(".track-title-row"))
    assert_equal %w[Drums Rhythm], all(".track-name").map(&:text)
    assert_selector "#projectSaveState", text: /unsaved/i
    click_on "Save project"
    assert_no_selector "#projectSaveState", visible: :visible # saved: no badge
    assert_equal %w[Drums Rhythm], projects(:alice_song).tracks.reload.map(&:name)

    find("button[aria-label='Mute Drums']").send_keys([ :alt, :arrow_down ])
    assert_equal %w[Rhythm Drums], all(".track-name").map(&:text)
    click_on "Save project"
    assert_no_selector "#projectSaveState", visible: :visible # saved: no badge
    assert_equal %w[Rhythm Drums], projects(:alice_song).tracks.reload.map(&:name)

    find("#hostSidebar [data-nav='projects']").click # back to the project list
    open_project "Bob jam"
    assert_selector ".track-name", text: "Bass"
    assert_no_selector ".track-label.reorderable"
  end

  test "a viewer saves their own mix, heard by them only, and goes back to the shared mix" do
    tracks(:bob_bass).update!(creator: users(:bob))
    open_rack_signed_in "alice@example.com"
    switch_to_projects
    open_project "Bob jam"
    assert_selector ".track-row .track-author[title='Added by Bob Durand']", text: "BD" # the author's initials, full name on hover
    assert_no_selector "tl-menu[label='Track actions: Bass']"
    assert_selector "#projectMeta", text: /\AShared by /, visible: :all
    assert_selector "#projectRole[title*='save your own mix']", text: /\AViewer\z/i
    find("button[aria-label='Mute Bass']").click
    assert_selector "button[aria-label='Mute Bass'][aria-pressed=true]"
    assert_selector "#projectSaveState", text: /Unsaved changes/i
    assert_selector "#rackDockPlaceholder", text: "Preset: SVT Bass.", visible: :all # a summary, no track sound to edit
    assert_no_selector "#projectShare", visible: true
    click_on "Save my mix"
    assert_selector "#projectSaveState", text: /\ARead-only\z/i
    assert_selector ".track-row.own-mix", text: "Bass"
    assert_not tracks(:bob_bass).reload.mute
    assert TrackMix.find_by(track: tracks(:bob_bass), user: users(:alice)).mute

    project_menu "Back to shared mix"
    assert_selector "button[aria-label='Mute Bass'][aria-pressed=false]"
    assert_no_selector "#projectResetMix", visible: true
    assert_not TrackMix.exists?(user: users(:alice))
  end

  test "a contributor adds tracks and saves only their own" do
    project_shares(:bob_jam_with_alice).update!(role: "contributor")
    lead = projects(:bob_jam).tracks.create!(name: "Alice lead", instrument: "keys", creator: users(:alice), position: 1)
    open_rack_signed_in "alice@example.com"
    switch_to_projects
    open_project "Bob jam"
    assert_selector "#projectRole[title='You add tracks and change the ones you added.']", text: /\AContributor\z/i
    assert_selector "#projectAddTrack", visible: true
    assert_selector "tl-menu[label='Track actions: Alice lead']"
    assert_no_selector "tl-menu[label='Track actions: Bass']"
    assert_no_selector "#projectEdit", visible: true
    assert_no_selector "#projectShare", visible: true

    find("button[aria-label='Mute Alice lead']").click
    find("button[aria-label='Mute Bass']").click
    assert_selector "#projectSaveState", text: /Unsaved changes/i
    click_on "Save project"
    assert_no_selector "#projectSaveState", text: /Unsaved changes/i
    assert lead.reload.mute
    assert_not tracks(:bob_bass).reload.mute # Bob's track keeps its shared mix
    assert TrackMix.find_by(track: tracks(:bob_bass), user: users(:alice)).mute # Alice's own mix

    project_menu "Back to shared mix"
    assert_selector "button[aria-label='Mute Bass'][aria-pressed=false]"
    assert_selector "button[aria-label='Mute Alice lead'][aria-pressed=true]"
    assert lead.reload.mute
  end

  test "the owner shares a project with a role, changes it and stops sharing" do
    open_rack_signed_in "alice@example.com"
    switch_to_projects
    open_project "Alice song"
    click_on "Share"
    within("dialog[open]") do
      assert_text "Only you can open this project."
      fill_in "Email", with: "nobody@example.com" # no account: an invitation, pending
      click_on "Share"
      assert_selector ".share-person.pending", text: "nobody@example.com"
      assert_selector ".share-person.pending tl-badge", text: /invited/i
      find("tl-icon-button[aria-label='Cancel the invitation of nobody@example.com']").click
      assert_no_selector ".share-person.pending"
      assert_empty projects(:alice_song).invitations

      fill_in "Email", with: "bob@example.com"
      find("select[aria-label='Role of the person you share with']").select "Contributor"
      click_on "Share"
      assert_selector ".share-person", text: users(:bob).display_name
      assert_text /People with access · 01/i
    end
    assert_selector "#projectKicker", text: /Shared with/i, visible: :all
    assert_equal [ users(:bob) ], projects(:alice_song).shared_with.to_a
    assert_equal "contributor", projects(:alice_song).shares.sole.role

    within("dialog[open]") do
      find("select[aria-label='Role of #{users(:bob).display_name}']").select "Editor"
    end
    assert_text "is now editor of “Alice song”"
    assert_equal "editor", projects(:alice_song).shares.sole.role

    within("dialog[open]") { select "Only me and editors", from: "Who sees the tracks contributors add" }
    assert_text "Contributors now see only your tracks"
    assert_equal "owner", projects(:alice_song).reload.contributions_visibility

    within("dialog[open]") do
      find("tl-icon-button[aria-label^='Stop sharing with']").click
      assert_text "Only you can open this project."
      find("[aria-label='Close']").click
    end
    assert_empty projects(:alice_song).shared_with.reload
  end

  test "plays a project, seeks in a lane and keeps playing in Tone" do
    open_rack_signed_in "carol@example.com"
    switch_to_projects
    import_audio "tone.wav"
    assert_selector ".track-clip .track-clip-name", text: "tone.wav" # decoded and drawn
    assert_selector "#projectRuler span", text: "1"

    find("#projectPlay").click
    assert_selector "#projectPlay[aria-pressed=true][aria-label=Pause]"
    switch_workspace "tone"
    position = page.evaluate_script("phase3Debug.projectPlayer.position")
    sleep 0.3
    assert page.evaluate_script("phase3Debug.projectPlayer.playing"), "switching to Tone must not stop the project"
    assert_operator page.evaluate_script("phase3Debug.projectPlayer.position"), :>, position

    switch_to_projects
    find("#projectPlay").click
    assert_selector "#projectPlay[aria-pressed=false][aria-label=Play]"
    find("#projectRewind").click
    assert_selector "#projectClock", text: "00:00.00"
    find(".track-lane-area").click(x: 5, y: 5, offset: :top_left) # near the start: 120 BPM, 16 bars = 32 s
    assert_in_delta 0.5, page.evaluate_script("phase3Debug.projectPlayer.position"), 0.5
  end

  test "guitar tracks play through their preset; input monitoring takes the live guitar" do
    id = with_audio(tracks(:alice_rhythm)).id
    open_rack_signed_in "alice@example.com"
    switch_to_projects
    open_project "Alice song"
    assert_track_meta "Rhythm", "Existing part · Guitar · Alice clean", wait: 20
    assert_equal [ "ready", "full" ], tone_of(id) # selected on opening: the live guitar would play through it

    find("button[aria-label='Input monitoring Rhythm']").click
    assert_selector "button[aria-label='Input monitoring Rhythm'][aria-pressed=true]"
    assert_selector "#rackDockPlaceholder", text: "your live guitar plays through this preset", visible: :all
    assert_equal id, evaluate_until("phase3Debug.projectPlayer.liveId", id), "the live guitar goes to the monitoring track"
    assert_equal "full", tone_of(id).last
  end

  test "a preset saved, renamed or deleted in Tone follows on its tracks" do
    id = with_audio(tracks(:alice_rhythm)).id # plays "Alice clean", a preset of the library
    open_rack_signed_in "alice@example.com"
    find("#presetSelect").find("option", exact_text: "Alice clean").select_option
    assert_selector "#presetTitle", exact_text: "Alice clean"
    switch_to_projects
    open_project "Alice song"
    assert_track_meta "Rhythm", "Existing part · Guitar · Alice clean", wait: 20
    page.execute_script("phase3Debug.trackTones.tones.get(#{id}).rack.before = true")

    switch_workspace "tone"
    page.evaluate_async_script(<<~JS)
      const done = arguments[0];
      const {rack} = phase3Debug;
      const pedal = rack.a.registry.records.find((r) => r.role !== 'nam' && r.role !== 'cabinet' && /overdrive|ts9/i.test(JSON.stringify(r)));
      rack.a.insert(pedal, rack.a.entries[0].id).then(() => done());
    JS
    click_on "Save"
    assert_toast "Preset “Alice clean” saved."
    switch_to_projects
    assert_track_meta "Rhythm", "Existing part · Guitar · Alice clean", wait: 20
    assert_equal [ false, "effect>nam>cabinet" ], JSON.parse(page.evaluate_async_script(<<~JS))
      const done = arguments[0];
      const {rack} = phase3Debug.trackTones.tones.get(#{id});
      rack.getState().then((state) => done(JSON.stringify([Boolean(rack.before), state.a.entries.map((e) => e.kind).join(">")])));
    JS

    switch_workspace "tone"
    click_on "Rename preset"
    within("dialog[open]") do
      fill_in "Preset name", with: "Crisp"
      click_on "Rename"
    end
    switch_to_projects
    assert_track_meta "Rhythm", "Existing part · Guitar · Crisp"

    switch_workspace "tone"
    find("#presetDelete").click
    within("dialog[open]") { click_on "Delete" }
    switch_to_projects
    assert_track_meta "Rhythm", "Existing part · Guitar · No preset"
    assert_nil page.evaluate_script("phase3Debug.trackTones.status(#{id})")
  end

  private
    # A guitar track plays through its preset only with audio to play.
    def with_audio(track)
      track.audio.attach(io: file_fixture("tone.wav").open, filename: "tone.wav", content_type: "audio/wav")
      track
    end

    # A track's instrument and sound: hidden under its name, read as its description.
    def assert_track_meta(name, meta, **options)
      assert_selector ".track-name[aria-description='#{meta}']", text: name, **options
    end

    # The page state moves on asynchronously: read it until it matches (or time runs out).
    def evaluate_until(script, expected, wait: Capybara.default_max_wait_time)
      deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + wait
      loop do
        value = page.evaluate_script(script)
        return value if value == expected || Process.clock_gettime(Process::CLOCK_MONOTONIC) > deadline
        sleep 0.1
      end
    end

    def expand_rack_dock
      find("#rackDockToggle").click if page.has_css?("body[data-rack-dock=collapsed]", wait: 0)
      assert_selector "body[data-rack-dock=expanded]"
    end

    # Import audio (straight to the file dialog without YouTube access), then
    # keep it as one track (no separation).
    def import_audio(fixture)
      click_on "Import audio"
      within("dialog[open]") do
        find("input[type=file]", visible: :all).attach_file(file_fixture(fixture))
        click_on "Import audio"
      end
      within("dialog[open]", text: "Keep audio or separate instruments") { click_on "Keep as one track" }
    end

    def open_project(name) = find("#studioHome tr", text: name).click

    # Leave, Reset mix, Delete… live in the project's ⋯ menu.
    def project_menu(action)
      menu = find("#projectMore")
      menu.shadow_root.find("[part=trigger]").click
      within(menu) { click_on action }
    end

    def tone_of(id)
      page.evaluate_script("(t => t && [t.state, t.applied])(phase3Debug.trackTones.tones.get(#{id}))")
    end

    def switch_to_projects = switch_workspace("projects")

    # Edit track and Delete track live in the track's ⋯ menu (tl-menu: the button is in its shadow root).
    def track_menu(name, action)
      menu = find("tl-menu[label='Track actions: #{name}']")
      menu.shadow_root.find("[part=trigger]").click
      within(menu) { click_on action }
    end

    def edit_track(name) = track_menu(name, "Edit track")

    def switch_workspace(name)
      find("#hostSidebar [data-nav='#{name}']").click
      assert_selector "body[data-workspace=#{name}]"
    end
end
