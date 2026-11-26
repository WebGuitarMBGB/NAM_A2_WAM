namespace :storage do
  desc "Copy Active Storage blobs from the local disk to the configured service (R2); FROM=local by default"
  task migrate: :environment do
    target = Rails.configuration.active_storage.service.to_s
    source = ENV.fetch("FROM", "local")
    abort "storage:migrate: the configured service is #{target}; set R2_BUCKET first" if target == source

    remaining = ActiveStorage::Blob.where(service_name: source).count
    puts "Copying #{remaining} blobs from #{source} to #{target}..."
    result = StorageMigration.new(from: source, to: target).run
    puts "Copied #{result.copied} blobs. Source files are kept."
    if result.missing.any?
      abort "#{result.missing.size} blobs are missing on #{source} and stay there: #{result.missing.join(", ")}"
    end
  end
end
