require "test_helper"
require "tmpdir"
class YoutubeDownloaderTest < ActiveSupport::TestCase
  test "subprocess reads stdout and stderr without deadlock and reports nonzero exits" do
    job=users(:alice).audio_imports.create!(url:"https://www.youtube.com/watch?v=9rPbKNMjuzI")
    Dir.mktmpdir do |dir|
      downloader=YoutubeDownloader.new(job,dir)
      assert_equal "ok\n",downloader.run(["ruby","-e","STDERR.puts 'diagnostic'; puts 'ok'"])
      assert_raises(RuntimeError) {downloader.run(["ruby","-e","exit 1"])}
      assert_raises(RuntimeError) {downloader.run(["ruby","-e","STDOUT.close; STDERR.close; sleep 3"],timeout:0.1)}
    end
  end
  test "cancellation and disk limit stop producer before publishing" do
    job=users(:alice).audio_imports.create!(url:"https://www.youtube.com/watch?v=9rPbKNMjuzI")
    Dir.mktmpdir do |dir|
      downloader=YoutubeDownloader.new(job,dir)
      job.update!(state:"cancelled")
      assert_raises(RuntimeError) {downloader.active!}
      job.update!(state:"downloading")
      File.open(File.join(dir,"large.partial"),"wb") { |io| io.truncate(YoutubeDownloader::MAX_BYTES*2+1) }
      error=assert_raises(RuntimeError) {downloader.run(["ruby","-e","sleep 5"])}
      assert_match(/storage limit/,error.message)
      assert_nil job.project_id
    end
  end
  test "live, overlong, missing, oversized and invalid audio are refused before publication" do
    job=users(:alice).audio_imports.create!(url:"https://www.youtube.com/watch?v=9rPbKNMjuzI")
    available=YoutubeDownloader.method(:available?)
    YoutubeDownloader.define_singleton_method(:available?) {true}
    Dir.mktmpdir do |dir|
      [{duration:1801},{duration:10,is_live:true},{duration:nil}].each do |metadata|
        downloader=YoutubeDownloader.new(job,dir)
        downloader.define_singleton_method(:run) { |*,**| metadata.to_json }
        assert_raises(RuntimeError) {downloader.download}
      end
      downloader=YoutubeDownloader.new(job,dir);calls=0
      downloader.define_singleton_method(:run) { |*,**| calls+=1;calls==1 ? {duration:10,id:"9rPbKNMjuzI",title:"test"}.to_json : "" }
      assert_raises(RuntimeError) {downloader.download}
      assert_nil job.reload.project_id
    end
  ensure
    YoutubeDownloader.define_singleton_method(:available?,available) if available
  end
  test "a YouTube bot check is logged and explained to the user" do
    job=users(:alice).audio_imports.create!(url:"https://www.youtube.com/watch?v=9rPbKNMjuzI")
    script="STDERR.puts 'WARNING: [youtube] No title found'; STDERR.puts \"ERROR: [youtube] 9rPbKNMjuzI: Sign in to confirm you\u2019re not a bot.\"; exit 1"
    log=StringIO.new;logger=Rails.logger;Rails.logger=ActiveSupport::Logger.new(log)
    Dir.mktmpdir do |dir|
      error=assert_raises(RuntimeError) {YoutubeDownloader.new(job,dir).run(["ruby","-e",script])}
      assert_equal "YouTube blocked this server; import an audio file instead",error.message
    end
    assert_match(/YouTube import #{job.id} failed: ERROR: \[youtube\] 9rPbKNMjuzI: Sign in to confirm/,log.string)
  ensure
    Rails.logger=logger if logger
  end
  test "other downloader failures keep the generic message and log the last error line" do
    job=users(:alice).audio_imports.create!(url:"https://www.youtube.com/watch?v=9rPbKNMjuzI")
    log=StringIO.new;logger=Rails.logger;Rails.logger=ActiveSupport::Logger.new(log)
    Dir.mktmpdir do |dir|
      error=assert_raises(RuntimeError) {YoutubeDownloader.new(job,dir).run(["ruby","-e","STDERR.puts 'ERROR: Video unavailable'; exit 1"])}
      assert_equal "YouTube unavailable or downloader needs updating",error.message
    end
    assert_match(/failed: ERROR: Video unavailable/,log.string)
  ensure
    Rails.logger=logger if logger
  end
  test "YOUTUBE_IMPORT_ENABLED=false makes the service unavailable even with yt-dlp installed" do
    environment=ENV.to_h
    Dir.mktmpdir do |dir|
      binary=File.join(dir,"yt-dlp");File.write(binary,"#!/bin/sh\n");File.chmod(0o755,binary)
      ENV["YT_DLP_PATH"]=binary
      skip "ffmpeg is not installed" unless system("ffmpeg","-version",out:File::NULL,err:File::NULL)
      ENV.delete("YOUTUBE_IMPORT_ENABLED");assert YoutubeDownloader.available?
      ENV["YOUTUBE_IMPORT_ENABLED"]="false";assert_not YoutubeDownloader.available?
    end
  ensure
    ENV.replace(environment)
  end
end
