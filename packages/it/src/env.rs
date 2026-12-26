//! What this program is told by its environment.

/// A variable that is set and not empty, as text. What is no whole text is read as nearly as it can be.
pub fn text(name: &str) -> Option<String> {
    path(name).map(|v| v.to_string_lossy().into_owned())
}
/// The same for one that names a file or a folder, whose every byte counts.
pub fn path(name: &str) -> Option<std::path::PathBuf> {
    std::env::var_os(name).filter(|v| !v.is_empty()).map(Into::into)
}
pub fn set(name: &str) -> bool {
    path(name).is_some()
}
