import React, { useState, useEffect, useCallback } from 'react';
import {
  StyleSheet,
  View,
  Text,
  Image,
  ScrollView,
  TouchableOpacity,
  RefreshControl,
  ActivityIndicator,
  Modal,
  Platform,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as SecureStore from 'expo-secure-store';
import { type AccuratePosition } from '@/lib/location';
import {
  CheckSquare,
  Clock,
  MapPin,
  Camera,
  CheckCircle,
  Clock3,
  AlertCircle,
  Plus,
  Send,
  User,
  ShieldAlert,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  Calendar,
  Hourglass,
  Paperclip,
  Play,
  Check,
  RotateCcw,
  Image as ImageIcon,
  Trash2,
  Eye,
  X,
} from 'lucide-react-native';
import { getTheme } from '@/constants/Theme';
import { useColorScheme } from '@/components/useColorScheme';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input, TextArea } from '@/components/ui/Input';
import { Sheet } from '@/components/ui/Sheet';
import { StatusChip } from '@/components/ui/StatusChip';
import { useToast } from '@/components/ui/Toast';
import { tasksService, employeesService } from '@/lib/api-service';
import { useAuth } from '@/lib/auth-context';
import { uploadToCloudinary } from '@/lib/cloudinary-service';
import { proofNote as proofNoteSchema, taskDetailsSchema } from '@flowhrms/validation';
import { shownFieldErrors, useFieldErrors, validateForm } from '@/lib/form-validation';

export interface TaskItem {
  id: string;
  title: string;
  description?: string;
  location?: string;
  dueDate?: string;
  dueTime?: string;
  priority?: 'HIGH' | 'MEDIUM' | 'LOW';
  rawStatus?: string;
  status: 'pending' | 'in_progress' | 'in_review' | 'completed';
  category?: 'audit' | 'delivery' | 'inspection' | string;
  proofRequirement?: 'NONE' | 'PHOTO' | 'FILE';
  assignedBy?: string;
  assignedTo?: string;
  hasSubmittedProof?: boolean;
  proofPhotoUrl?: string | null;
  proofNote?: string | null;
  createdAt?: string;
}

/** How each status looks on a list card: a soft disc, a solid dot, a matching edge. */
const TASK_STATUS_LOOK: Record<
  TaskItem['status'],
  { label: string; solid: string; tint: string; text: string; Icon: typeof Check }
> = {
  pending: { label: 'To do', solid: '#94A3B8', tint: '#F1F5F9', text: '#475569', Icon: Clock },
  in_progress: { label: 'In progress', solid: '#6366F1', tint: '#EEF0FF', text: '#4F46E5', Icon: Play },
  in_review: { label: 'In review', solid: '#D97706', tint: '#FEF3E2', text: '#B45309', Icon: Hourglass },
  completed: { label: 'Completed', solid: '#16A34A', tint: '#E8F7EE', text: '#15803D', Icon: Check },
};

const PRIORITY_LOOK: Record<NonNullable<TaskItem['priority']>, { label: string; bg: string; text: string }> = {
  HIGH: { label: 'High', bg: '#FDECEC', text: '#B91C1C' },
  MEDIUM: { label: 'Medium', bg: '#FEF3E2', text: '#B45309' },
  LOW: { label: 'Low', bg: '#F1F5F9', text: '#475569' },
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Due 7 Oct" (with the year when it isn't this year); "Overdue · 7 Oct" once it has passed. */
function dueLabel(dueDate: string | undefined, done: boolean): { text: string; overdue: boolean } | null {
  if (!dueDate) return null;
  const [y, m, d] = dueDate.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return { text: dueDate, overdue: false };
  const now = new Date();
  const day = `${d} ${MONTHS[m - 1]}${y !== now.getFullYear() ? ` ${y}` : ''}`;
  const today = now.getFullYear() * 10000 + (now.getMonth() + 1) * 100 + now.getDate();
  const overdue = !done && y * 10000 + m * 100 + d < today;
  return { text: overdue ? `Overdue · ${day}` : `Due ${day}`, overdue };
}

/**
 * Mobile Tasks Screen
 * Directly connected to live PostgreSQL database via /api/v1/tasks.
 */
export default function TasksScreen() {
  const colorScheme = useColorScheme();
  const t = getTheme(colorScheme);
  const toast = useToast();

  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [activeFilter, setActiveFilter] = useState<'all' | 'pending' | 'in_review' | 'completed'>('all');

  const { isAdmin } = useAuth();
  const [employeesList, setEmployeesList] = useState<Array<{ id: string; name: string; role?: string; email?: string; designation?: string }>>([]);
  const [selectedAssignee, setSelectedAssignee] = useState<string>('');
  const [assigneeDropdownOpen, setAssigneeDropdownOpen] = useState<boolean>(false);

  // Proof Submission Sheet
  const [proofSheetOpen, setProofSheetOpen] = useState(false);
  const [selectedTask, setSelectedTask] = useState<TaskItem | null>(null);
  const [proofNote, setProofNote] = useState('');
  const [submittingProof, setSubmittingProof] = useState(false);
  const [capturedPhotoUri, setCapturedPhotoUri] = useState<string | null>(null);
  const [capturedPhotoBase64, setCapturedPhotoBase64] = useState<string | null>(null);
  const [capturedGeo, setCapturedGeo] = useState<AccuratePosition | null>(null);
  const [capturingGeoPhoto, setCapturingGeoPhoto] = useState(false);
  const [previewPhotoUrl, setPreviewPhotoUrl] = useState<string | null>(null);
  const [detailTask, setDetailTask] = useState<TaskItem | null>(null);

  // Create Task Sheet
  const [createSheetOpen, setCreateSheetOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newPriority, setNewPriority] = useState<'HIGH' | 'MEDIUM' | 'LOW'>('MEDIUM');
  const [newProofReq, setNewProofReq] = useState<'NONE' | 'PHOTO' | 'FILE'>('PHOTO');
  const [creating, setCreating] = useState(false);
  const createErrors = useFieldErrors();
  const proofErrors = useFieldErrors();

  // Load tasks from real PostgreSQL database
  const loadTasksData = useCallback(async () => {
    try {
      const res = await tasksService.getTasks();
      if (res.ok && res.data) {
        const list = Array.isArray(res.data.tasks) ? res.data.tasks : [];
        console.log(`📱 [Mobile App] Tasks refreshed from DB: ${list.length} task(s) found`);
        setTasks(list);
      }
    } catch (err) {
      console.warn('Failed to load tasks from DB:', err);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadTasksData();
    employeesService.getEmployees().then((res) => {
      if (res.data?.employees && res.data.employees.length > 0) {
        const list = res.data.employees;
        setEmployeesList(list);
        setSelectedAssignee(list[0].name);
      }
    }).catch(() => {});
    // Old builds cached raw proof links on the device; they no longer open.
    SecureStore.deleteItemAsync('flowhrms_cached_proof_urls').catch(() => {});

    // Recover camera result if Android OS temporarily recycled the activity
    if (Platform.OS === 'android') {
      ImagePicker.getPendingResultAsync().then((pending: any) => {
        if (pending && !pending.canceled && pending.assets && pending.assets[0]) {
          setCapturedPhotoUri(pending.assets[0].uri);
          setProofSheetOpen(true);
        }
      }).catch(() => {});
    }
  }, [loadTasksData]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await loadTasksData();
  }, [loadTasksData]);

  // Handle Starting Task (NOT_STARTED -> IN_PROGRESS)
  const handleStartTask = async (task: TaskItem) => {
    try {
      const res = await tasksService.updateTaskStatus(task.id, 'in_progress');
      if (res.ok && res.success) {
        toast.info('Task Started', `"${task.title}" marked as in progress.`);
        await loadTasksData();
      } else {
        toast.error('Update Failed', res.error || 'Could not update task status.');
      }
    } catch {
      toast.error('Network Error', 'Check your server connection.');
    }
  };

  // Approve Task (Admin capability)
  const handleApproveTask = async (task: TaskItem) => {
    try {
      const res = await tasksService.updateTaskStatus(task.id, 'completed', 'Approved by Manager');
      if (res.ok && res.success) {
        toast.success('Task Approved', `Task "${task.title}" approved and marked completed.`);
        await loadTasksData();
      } else {
        toast.error('Approval Failed', res.error || 'Could not approve task.');
      }
    } catch {
      toast.error('Network Error', 'Check your connection to server.');
    }
  };

  // Open Proof Sheet for In-Progress Task
  const handleOpenProofSheet = (task: TaskItem) => {
    setSelectedTask(task);
    setProofNote('');
    proofErrors.resetErrors();
    setProofSheetOpen(true);
  };

  // Capture Live Camera Photo
  const handleCaptureProofFromCamera = async () => {
    setCapturingGeoPhoto(true);
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        toast.error('Camera Permission', 'Camera permission is required to capture work evidence.');
        setCapturingGeoPhoto(false);
        return;
      }

      // Lightweight camera capture without heavy base64 memory overhead
      // (Bypasses Android OOM activity kills that cause "Cannot connect to Expo CLI")
      const result = await ImagePicker.launchCameraAsync({
        allowsEditing: false,
        quality: 0.7,
        base64: false,
      });

      if (!result.canceled && result.assets && result.assets[0]) {
        setCapturedPhotoUri(result.assets[0].uri);
        setCapturedPhotoBase64(null);
        // No location here: FlowHRMS reads location only at check-in,
        // check-out and field-visit taps (the published promise).
        toast.info('Photo Captured', 'Ready for submission.');
      }
    } catch (err: any) {
      toast.error('Camera Error', 'Could not open the camera. Please try again.');
    } finally {
      setCapturingGeoPhoto(false);
    }
  };

  // Select Photo Proof from Gallery
  const handleCaptureProofFromGallery = async () => {
    setCapturingGeoPhoto(true);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [4, 3],
        quality: 0.7,
        base64: false,
      });

      if (!result.canceled && result.assets && result.assets[0]) {
        setCapturedPhotoUri(result.assets[0].uri);
        setCapturedPhotoBase64(result.assets[0].base64 || null);
        toast.info('Photo Attached', 'Ready for submission.');
      }
    } catch (err: any) {
      toast.error('Gallery Error', 'Could not open your photos. Please try again.');
    } finally {
      setCapturingGeoPhoto(false);
    }
  };

  // Submit Proof to Database (IN_PROGRESS -> SUBMITTED_FOR_REVIEW)
  const handleSubmitProof = async () => {
    if (!selectedTask) return;
    // The shared rule for proof notes (at most 1000 characters); this
    // screen also asks for a note with every proof.
    const noteCheck = validateForm(proofNoteSchema, proofNote);
    if (!noteCheck.ok) {
      proofErrors.setErrors({ note: noteCheck.errors.form });
      return;
    }
    if (!noteCheck.data) {
      proofErrors.setErrors({ note: 'Please enter a note describing completion or photo confirmation.' });
      return;
    }
    proofErrors.resetErrors();

    // Strict validation: if task requires PHOTO, must have capturedPhotoUri
    if (selectedTask.proofRequirement === 'PHOTO' && !capturedPhotoUri) {
      toast.error('Photo Proof Required', 'This task mandates photo evidence. Please snap or attach a photo before submitting.');
      return;
    }

    setSubmittingProof(true);
    try {
      let uploadedPhotoUrl = '';
      if (capturedPhotoUri) {
        toast.info('Uploading Photo', 'Uploading your photo proof...');
        const cloudRes = await uploadToCloudinary({
          uri: capturedPhotoUri,
          base64: capturedPhotoBase64,
          name: capturedPhotoUri.split('/').pop() || 'photo_proof.jpg',
          type: 'image/jpeg',
          folderCategory: 'task-proofs',
          subFolder: selectedTask.id,
        });

        if (!cloudRes.ok || !cloudRes.url) {
          toast.error(
            'Upload Failed',
            cloudRes.error || 'Could not upload photo proof to Cloudinary. Please try again.'
          );
          setSubmittingProof(false);
          return; // STOP! Never submit task if photo upload failed
        }

        uploadedPhotoUrl = cloudRes.url;
      }

      // The photo travels as the proof file, never as a link in the note.
      const fullProofNote = noteCheck.data;

      const res = await tasksService.updateTaskStatus(
        selectedTask.id,
        'submitted_for_review',
        fullProofNote,
        uploadedPhotoUrl || undefined
      );

      if (res.ok && res.success) {
        setProofSheetOpen(false);
        setProofNote('');
        setCapturedPhotoUri(null);
        setCapturedPhotoBase64(null);
        setCapturedGeo(null);
        setSelectedTask(null);
        setActiveFilter('in_review');
        toast.success(
          'Proof Submitted',
          uploadedPhotoUrl
            ? 'Your note and photo were sent to your manager for review.'
            : 'Your note was sent to your manager for review.'
        );
        await loadTasksData();
      } else if (res.fieldErrors?.note) {
        proofErrors.setErrors({ note: res.fieldErrors.note });
      } else {
        toast.error('Submission Failed', res.error || 'Failed to submit task proof.');
      }
    } catch (err: any) {
      toast.error('Network Error', 'Could not send your proof. Please try again.');
    } finally {
      setSubmittingProof(false);
    }
  };

  // Create New Task in Database
  const handleCreateTask = async () => {
    // The shared rules the server checks (taskDetailsSchema).
    const checked = validateForm(taskDetailsSchema, {
      title: newTitle,
      description: newDescription,
      dueDate: new Date().toISOString().split('T')[0],
    });
    if (!checked.ok) {
      createErrors.setErrors(checked.errors);
      if (checked.errors.dueDate) toast.error('Creation Failed', checked.errors.dueDate);
      return;
    }
    createErrors.resetErrors();

    setCreating(true);
    try {
      const res = await tasksService.createTask({
        title: checked.data.title,
        description: checked.data.description,
        priority: newPriority,
        proofRequirement: newProofReq,
        assignedTo: selectedAssignee || undefined,
        dueDate: checked.data.dueDate,
      });
      const serverErrors = shownFieldErrors(res.fieldErrors, ['title', 'description']);

      if (res.ok && res.success) {
        setCreateSheetOpen(false);
        setNewTitle('');
        setNewDescription('');
        toast.success('Task Created', 'The task has been assigned.');
        await loadTasksData();
      } else if (serverErrors) {
        createErrors.setErrors(serverErrors);
      } else {
        toast.error('Creation Failed', res.error || 'Could not create task.');
      }
    } catch {
      toast.error('Network Error', 'Could not reach server.');
    } finally {
      setCreating(false);
    }
  };

  // Filter tasks
  const pendingCount = tasks.filter((t) => t.status === 'pending' || t.status === 'in_progress').length;
  const inReviewCount = tasks.filter((t) => t.status === 'in_review').length;
  const completedCount = tasks.filter((t) => t.status === 'completed').length;

  const filteredTasks = tasks.filter((task) => {
    if (activeFilter === 'pending') {
      return task.status === 'pending' || task.status === 'in_progress';
    }
    if (activeFilter === 'in_review') {
      return task.status === 'in_review';
    }
    if (activeFilter === 'completed') {
      return task.status === 'completed';
    }
    return true;
  });

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: t.colors.surfaceCanvasWarm }]}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={t.colors.brandPrimary}
          colors={[t.colors.brandPrimary]}
        />
      }
      showsVerticalScrollIndicator={false}
    >
      {/* Top Header */}
      <View style={styles.headerRow}>
        <View style={{ flex: 1, marginRight: 10 }}>
          <Text style={[styles.heading, { color: t.colors.brandNavy }]}>
            {isAdmin ? 'Team Tasks' : 'My Field Tasks'}
          </Text>
          <Text style={[styles.subheading, { color: t.colors.textSecondary }]} numberOfLines={2}>
            {isAdmin
              ? 'Assign & monitor field operations across your team'
              : 'Tasks assigned by your manager'}
          </Text>
        </View>

        {/* Assign Task button */}
        {isAdmin && (
          <TouchableOpacity
            style={[styles.newTaskBtn, { backgroundColor: t.colors.brandPrimary }]}
            activeOpacity={0.8}
            onPress={() => {
              createErrors.resetErrors();
              setCreateSheetOpen(true);
            }}
          >
            <Plus size={15} color="#FFFFFF" strokeWidth={2.5} />
            <Text style={styles.newTaskBtnText}>Assign Task</Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Filter Tabs */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.filterRow}
      >
        {[
          { key: 'all' as const, label: 'All', count: tasks.length },
          { key: 'pending' as const, label: 'To Do', count: pendingCount },
          { key: 'in_review' as const, label: 'In Review', count: inReviewCount },
          { key: 'completed' as const, label: 'Completed', count: completedCount },
        ].map((tab) => {
          const isActive = activeFilter === tab.key;
          return (
            <TouchableOpacity
              key={tab.key}
              style={[
                styles.filterTab,
                isActive
                  ? { backgroundColor: t.colors.brandNavy, borderColor: t.colors.brandNavy }
                  : { backgroundColor: t.colors.surfaceDefault, borderColor: t.colors.borderDefault },
              ]}
              onPress={() => setActiveFilter(tab.key)}
              activeOpacity={0.7}
              accessibilityRole="tab"
              accessibilityState={{ selected: isActive }}
            >
              <Text style={[styles.filterTabText, { color: isActive ? '#FFFFFF' : t.colors.textSecondary }]}>
                {tab.label}
              </Text>
              <View
                style={[
                  styles.filterCount,
                  { backgroundColor: isActive ? 'rgba(255,255,255,0.18)' : t.colors.surfaceSunken },
                ]}
              >
                <Text style={[styles.filterCountText, { color: isActive ? '#FFFFFF' : t.colors.textSecondary }]}>
                  {tab.count}
                </Text>
              </View>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      {/* Task List */}
      {loading ? (
        <Card style={styles.loadingCard}>
          <ActivityIndicator size="small" color={t.colors.brandPrimary} />
          <Text style={[styles.loadingText, { color: t.colors.textSecondary }]}>
            Loading tasks…
          </Text>
        </Card>
      ) : filteredTasks.length === 0 ? (
        <Card style={styles.emptyCard}>
          <CheckSquare size={36} color={t.colors.textTertiary} />
          <Text style={[styles.emptyTitle, { color: t.colors.textPrimary }]}>No Tasks Found</Text>
          <Text style={[styles.emptyBody, { color: t.colors.textSecondary }]}>
            {activeFilter === 'pending'
              ? 'Great job! You have no pending tasks assigned at the moment.'
              : activeFilter === 'completed'
              ? 'No completed tasks recorded yet.'
              : 'No tasks found. Any work assigned to you by your manager will appear here.'}
          </Text>
        </Card>
      ) : (
        <View style={styles.taskList}>
          {filteredTasks.map((task) => {
            const look = TASK_STATUS_LOOK[task.status] ?? TASK_STATUS_LOOK.pending;
            const StatusIcon = look.Icon;
            const priority = task.priority ? PRIORITY_LOOK[task.priority] : null;
            const due = dueLabel(task.dueDate, task.status === 'completed');
            const needsProof = task.proofRequirement === 'PHOTO' || task.proofRequirement === 'FILE';
            const proofSent =
              Boolean(task.proofPhotoUrl) || task.status === 'in_review' || task.status === 'completed';

            return (
              <TouchableOpacity
                key={task.id}
                activeOpacity={0.85}
                onPress={() => setDetailTask(task)}
                accessibilityRole="button"
                accessibilityLabel={`${task.title}. ${look.label}${due ? `. ${due.text}` : ''}`}
                style={[
                  styles.taskCard,
                  { backgroundColor: t.colors.surfaceDefault, borderColor: t.colors.borderDefault },
                ]}
              >
                <View style={[styles.taskAccent, { backgroundColor: look.solid }]} />

                <View style={[styles.statusDisc, { backgroundColor: look.tint }]}>
                  <View style={[styles.statusDot, { backgroundColor: look.solid }]}>
                    <StatusIcon size={13} color="#FFFFFF" strokeWidth={2.8} />
                  </View>
                </View>

                <View style={styles.taskBody}>
                  <View style={styles.taskTopRow}>
                    <View style={styles.taskTags}>
                      {priority ? (
                        <View style={[styles.priorityTag, { backgroundColor: priority.bg }]}>
                          <Text style={[styles.priorityTagText, { color: priority.text }]}>{priority.label}</Text>
                        </View>
                      ) : null}
                      <Text style={[styles.statusLabel, { color: look.text }]}>{look.label}</Text>
                    </View>
                    {due ? (
                      <View style={styles.dueTag}>
                        <Calendar size={13} color={due.overdue ? '#B91C1C' : t.colors.textTertiary} />
                        <Text style={[styles.dueText, { color: due.overdue ? '#B91C1C' : t.colors.textSecondary }]}>
                          {due.text}
                        </Text>
                      </View>
                    ) : null}
                  </View>

                  <Text style={[styles.taskCardTitle, { color: t.colors.textPrimary }]} numberOfLines={2}>
                    {task.title}
                  </Text>

                  {isAdmin && task.assignedTo ? (
                    <View style={styles.assigneeRow}>
                      <User size={12} color={t.colors.textTertiary} />
                      <Text style={[styles.assigneeText, { color: t.colors.textSecondary }]} numberOfLines={1}>
                        {task.assignedTo}
                      </Text>
                    </View>
                  ) : null}

                  {needsProof ? (
                    <View
                      style={[
                        styles.proofTag,
                        { backgroundColor: proofSent ? '#E8F7EE' : t.colors.brandPrimarySubtle },
                      ]}
                    >
                      {proofSent ? (
                        <CheckCircle size={13} color="#15803D" />
                      ) : task.proofRequirement === 'PHOTO' ? (
                        <Camera size={13} color={t.colors.brandPrimaryHover} />
                      ) : (
                        <Paperclip size={13} color={t.colors.brandPrimaryHover} />
                      )}
                      <Text
                        style={[
                          styles.proofTagText,
                          { color: proofSent ? '#15803D' : t.colors.brandPrimaryHover },
                        ]}
                      >
                        {proofSent
                          ? 'Proof sent'
                          : task.proofRequirement === 'PHOTO'
                          ? 'Photo proof needed'
                          : 'File needed'}
                      </Text>
                    </View>
                  ) : null}
                </View>

                <ChevronRight size={20} color={t.colors.textTertiary} />
              </TouchableOpacity>
            );
          })}
        </View>
      )}

      {/* ========================================================
          SUBMIT PROOF SHEET
         ======================================================== */}
      <Sheet
        open={proofSheetOpen}
        onClose={() => setProofSheetOpen(false)}
        title="Submit Task Proof"
        footer={
          <View style={styles.modalActions}>
            <View style={{ flex: 1 }}>
              <Button
                variant="secondary"
                onPress={() => setProofSheetOpen(false)}
                disabled={submittingProof}
              >
                Cancel
              </Button>
            </View>
            <View style={{ flex: 2 }}>
              <Button
                variant="primary"
                onPress={handleSubmitProof}
                loading={submittingProof}
                leadingIcon={<Send size={15} color="#FFFFFF" />}
              >
                Submit Proof
              </Button>
            </View>
          </View>
        }
      >
        <View style={styles.sheetBody}>
          <Text style={[t.typography.bodySemibold, { color: t.colors.textPrimary }]}>
            {selectedTask?.title}
          </Text>
          <Text style={[t.typography.caption, { color: t.colors.textSecondary, marginTop: 2, marginBottom: 14 }]}>
            {selectedTask?.proofRequirement === 'PHOTO'
              ? 'Please add a note and a photo before submitting for review.'
              : 'Record your completion notes for manager review.'}
          </Text>

          <TextArea
            label="Completion Observation / Notes"
            placeholder="e.g. Completed inspection of Bay 4. Shelf items reconciled and verified."
            value={proofNote}
            onChangeText={(v) => {
              setProofNote(v);
              proofErrors.clearError('note');
            }}
            error={proofErrors.errors.note}
            multiline
            numberOfLines={3}
          />

          <View style={{ marginTop: 14 }}>
            <Text style={[t.typography.label, { color: t.colors.textPrimary, marginBottom: 8 }]}>
              {selectedTask?.proofRequirement === 'PHOTO'
                ? 'Photo Evidence (Required)'
                : 'Photo Evidence (Optional)'}
            </Text>

            {capturedPhotoUri ? (
              <View
                style={[
                  styles.capturedPhotoCard,
                  {
                    backgroundColor: t.colors.surfaceSunken,
                    borderColor: t.colors.borderDefault,
                    marginTop: 0,
                  },
                ]}
              >
                <Image source={{ uri: capturedPhotoUri }} style={styles.capturedPhotoThumb} />
                <View style={{ flex: 1, gap: 4 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                    <CheckCircle size={15} color={t.colors.accentPositive} />
                    <Text style={[styles.capturedPhotoTitle, { color: t.colors.textPrimary }]}>
                      Photo Evidence Attached
                    </Text>
                  </View>

                  {capturedGeo ? (
                    <View style={styles.geoPill}>
                      <MapPin size={11} color={t.colors.brandPrimary} />
                      <Text style={[styles.geoPillText, { color: t.colors.brandNavy }]}>
                        GPS: {capturedGeo.latitude.toFixed(4)}°N, {capturedGeo.longitude.toFixed(4)}°E (±{Math.round(capturedGeo.accuracy || 10)}m)
                      </Text>
                    </View>
                  ) : (
                    <Text style={{ fontSize: 11, color: t.colors.textSecondary }}>
                      Ready to submit
                    </Text>
                  )}

                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 4 }}>
                    <TouchableOpacity
                      style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
                      onPress={handleCaptureProofFromCamera}
                      disabled={capturingGeoPhoto}
                    >
                      <RotateCcw size={12} color={t.colors.brandPrimary} />
                      <Text style={{ fontSize: 11, color: t.colors.brandPrimary, fontWeight: '700' }}>
                        Retake
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
                      onPress={handleCaptureProofFromGallery}
                      disabled={capturingGeoPhoto}
                    >
                      <ImageIcon size={12} color={t.colors.brandPrimary} />
                      <Text style={{ fontSize: 11, color: t.colors.brandPrimary, fontWeight: '700' }}>
                        Gallery
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
                      onPress={() => {
                        setCapturedPhotoUri(null);
                        setCapturedPhotoBase64(null);
                        setCapturedGeo(null);
                      }}
                      disabled={capturingGeoPhoto}
                    >
                      <Trash2 size={12} color="#DC2626" />
                      <Text style={{ fontSize: 11, color: '#DC2626', fontWeight: '700' }}>
                        Remove
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              </View>
            ) : (
              <View style={styles.proofPickerRow}>
                <TouchableOpacity
                  style={[
                    styles.proofPickerBtn,
                    {
                      backgroundColor: t.colors.surfaceSunken,
                      borderColor: capturingGeoPhoto ? t.colors.brandPrimary : t.colors.borderDefault,
                    },
                  ]}
                  onPress={handleCaptureProofFromCamera}
                  disabled={capturingGeoPhoto}
                  activeOpacity={0.7}
                >
                  {capturingGeoPhoto ? (
                    <ActivityIndicator size="small" color={t.colors.brandPrimary} />
                  ) : (
                    <Camera size={24} color={t.colors.brandPrimary} />
                  )}
                  <Text style={[styles.proofPickerBtnTitle, { color: t.colors.textPrimary }]}>
                    Snap with Camera
                  </Text>
                  <Text style={[styles.proofPickerBtnSub, { color: t.colors.textSecondary }]}>
                    Take a new photo
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[
                    styles.proofPickerBtn,
                    {
                      backgroundColor: t.colors.surfaceSunken,
                      borderColor: capturingGeoPhoto ? t.colors.brandPrimary : t.colors.borderDefault,
                    },
                  ]}
                  onPress={handleCaptureProofFromGallery}
                  disabled={capturingGeoPhoto}
                  activeOpacity={0.7}
                >
                  <ImageIcon size={24} color={t.colors.brandPrimary} />
                  <Text style={[styles.proofPickerBtnTitle, { color: t.colors.textPrimary }]}>
                    Choose from Gallery
                  </Text>
                  <Text style={[styles.proofPickerBtnSub, { color: t.colors.textSecondary }]}>
                    Upload existing image file
                  </Text>
                </TouchableOpacity>
              </View>
            )}
          </View>
        </View>
      </Sheet>

      {/* ========================================================
          CREATE NEW TASK SHEET
         ======================================================== */}
      <Sheet
        open={createSheetOpen}
        onClose={() => setCreateSheetOpen(false)}
        title="Create New Task"
        footer={
          <View style={styles.modalActions}>
            <View style={{ flex: 1 }}>
              <Button
                variant="secondary"
                onPress={() => setCreateSheetOpen(false)}
                disabled={creating}
              >
                Cancel
              </Button>
            </View>
            <View style={{ flex: 2 }}>
              <Button
                variant="primary"
                onPress={handleCreateTask}
                loading={creating}
              >
                Dispatch Task
              </Button>
            </View>
          </View>
        }
      >
        <View style={styles.sheetBody}>
          <Input
            label="Task Title *"
            placeholder="e.g. Audit Delivery Invoices"
            value={newTitle}
            onChangeText={(v) => {
              setNewTitle(v);
              createErrors.clearError('title');
            }}
            error={createErrors.errors.title}
          />

          <View style={{ marginTop: 12 }}>
            <TextArea
              label="Description / Instructions"
              placeholder="Provide instructions or location details..."
              value={newDescription}
              onChangeText={(v) => {
                setNewDescription(v);
                createErrors.clearError('description');
              }}
              error={createErrors.errors.description}
              multiline
              numberOfLines={2}
            />
          </View>

          {/* Assign To Employee Dropdown List */}
          <Text style={[styles.label, { color: t.colors.textPrimary, marginTop: 14, marginBottom: 6 }]}>
            Assign To Employee *
          </Text>
          <View style={styles.dropdownContainer}>
            {/* Dropdown Trigger Box */}
            <TouchableOpacity
              style={[
                styles.dropdownTrigger,
                {
                  backgroundColor: t.colors.surfaceSunken,
                  borderColor: assigneeDropdownOpen ? t.colors.brandPrimary : t.colors.borderDefault,
                },
              ]}
              activeOpacity={0.8}
              onPress={() => setAssigneeDropdownOpen((prev) => !prev)}
            >
              <View style={styles.dropdownLeft}>
                <View style={[styles.avatarCircle, { backgroundColor: t.colors.brandPrimarySubtle }]}>
                  <User size={15} color={t.colors.brandPrimary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.dropdownSelectedName, { color: t.colors.textPrimary }]}>
                    {selectedAssignee || 'Select an employee'}
                  </Text>
                  {(() => {
                    const activeEmp = employeesList.find((e) => e.name === selectedAssignee);
                    return activeEmp ? (
                      <Text style={[styles.dropdownSelectedMeta, { color: t.colors.textSecondary }]} numberOfLines={1}>
                        {activeEmp.designation || activeEmp.role || 'Employee'} • {activeEmp.email}
                      </Text>
                    ) : (
                      <Text style={[styles.dropdownSelectedMeta, { color: t.colors.textTertiary }]}>
                        Tap to choose team member
                      </Text>
                    );
                  })()}
                </View>
              </View>
              {assigneeDropdownOpen ? (
                <ChevronUp size={18} color={t.colors.textSecondary} />
              ) : (
                <ChevronDown size={18} color={t.colors.textSecondary} />
              )}
            </TouchableOpacity>

            {/* Dropdown Options List */}
            {assigneeDropdownOpen && (
              <View
                style={[
                  styles.dropdownMenu,
                  {
                    backgroundColor: t.colors.surfaceDefault,
                    borderColor: t.colors.borderDefault,
                  },
                ]}
              >
                {employeesList.length === 0 ? (
                  <View style={styles.dropdownEmpty}>
                    <Text style={{ color: t.colors.textSecondary, fontSize: 12 }}>
                      Loading employees...
                    </Text>
                  </View>
                ) : (
                  employeesList.map((emp) => {
                    const isSelected = selectedAssignee === emp.name;
                    return (
                      <TouchableOpacity
                        key={emp.id}
                        style={[
                          styles.dropdownItem,
                          isSelected && { backgroundColor: t.colors.brandPrimarySubtle },
                        ]}
                        activeOpacity={0.7}
                        onPress={() => {
                          setSelectedAssignee(emp.name);
                          setAssigneeDropdownOpen(false);
                        }}
                      >
                        <View style={styles.dropdownItemLeft}>
                          <View
                            style={[
                              styles.itemAvatar,
                              {
                                backgroundColor: isSelected
                                  ? t.colors.brandPrimary
                                  : t.colors.surfaceSunken,
                              },
                            ]}
                          >
                            <Text
                              style={{
                                color: isSelected ? '#FFFFFF' : t.colors.textPrimary,
                                fontSize: 11,
                                fontWeight: '700',
                              }}
                            >
                              {emp.name.substring(0, 2).toUpperCase()}
                            </Text>
                          </View>
                          <View style={{ flex: 1 }}>
                            <Text
                              style={[
                                styles.dropdownItemName,
                                {
                                  color: isSelected ? t.colors.brandPrimary : t.colors.textPrimary,
                                  fontWeight: isSelected ? '700' : '600',
                                },
                              ]}
                            >
                              {emp.name}
                            </Text>
                            <Text style={[styles.dropdownItemSub, { color: t.colors.textTertiary }]} numberOfLines={1}>
                              {emp.designation || emp.role || 'Employee'} • {emp.email}
                            </Text>
                          </View>
                        </View>
                        {isSelected && <Check size={16} color={t.colors.brandPrimary} strokeWidth={2.5} />}
                      </TouchableOpacity>
                    );
                  })
                )}
              </View>
            )}
          </View>

          <Text style={[styles.label, { color: t.colors.textPrimary, marginTop: 12 }]}>Priority</Text>
          <View style={styles.selectorRow}>
            {(['LOW', 'MEDIUM', 'HIGH'] as const).map((p) => (
              <TouchableOpacity
                key={p}
                style={[
                  styles.selectorBtn,
                  newPriority === p
                    ? { backgroundColor: t.colors.brandPrimary, borderColor: t.colors.brandPrimary }
                    : { backgroundColor: t.colors.surfaceCanvas, borderColor: t.colors.borderDefault },
                ]}
                onPress={() => setNewPriority(p)}
              >
                <Text
                  style={[
                    styles.selectorText,
                    { color: newPriority === p ? '#FFFFFF' : t.colors.textPrimary },
                  ]}
                >
                  {p}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={[styles.label, { color: t.colors.textPrimary, marginTop: 12 }]}>
            Proof Requirement
          </Text>
          <View style={styles.selectorRow}>
            {[
              { key: 'NONE' as const, label: 'None' },
              { key: 'PHOTO' as const, label: 'Photo' },
              { key: 'FILE' as const, label: 'Document' },
            ].map((pr) => (
              <TouchableOpacity
                key={pr.key}
                style={[
                  styles.selectorBtn,
                  newProofReq === pr.key
                    ? { backgroundColor: t.colors.brandNavy, borderColor: t.colors.brandNavy }
                    : { backgroundColor: t.colors.surfaceCanvas, borderColor: t.colors.borderDefault },
                ]}
                onPress={() => setNewProofReq(pr.key)}
              >
                <Text
                  style={[
                    styles.selectorText,
                    { color: newProofReq === pr.key ? '#FFFFFF' : t.colors.textPrimary },
                  ]}
                >
                  {pr.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
      </Sheet>

      {/* ========================================================
          TASK DETAILS MODAL / BOTTOM SHEET
         ======================================================== */}
      <Sheet
        open={Boolean(detailTask)}
        onClose={() => setDetailTask(null)}
        title="Task Overview"
        footer={
          detailTask ? (
            <View style={{ flexDirection: 'row', gap: 10, width: '100%' }}>
              <View style={{ flex: 1 }}>
                <Button variant="secondary" onPress={() => setDetailTask(null)}>
                  Close
                </Button>
              </View>
              {isAdmin ? (
                detailTask.status === 'in_review' ? (
                  <View style={{ flex: 2 }}>
                    <Button
                      variant="primary"
                      onPress={() => {
                        const target = detailTask;
                        setDetailTask(null);
                        handleApproveTask(target);
                      }}
                      leadingIcon={<CheckCircle size={15} color="#FFFFFF" />}
                    >
                      Approve & Complete
                    </Button>
                  </View>
                ) : null
              ) : (
                detailTask.status === 'pending' ? (
                  <View style={{ flex: 2 }}>
                    <Button
                      variant="primary"
                      onPress={() => {
                        const target = detailTask;
                        setDetailTask(null);
                        handleStartTask(target);
                      }}
                      leadingIcon={<Clock3 size={15} color="#FFFFFF" />}
                    >
                      Start Task
                    </Button>
                  </View>
                ) : detailTask.status === 'in_progress' ? (
                  <View style={{ flex: 2 }}>
                    <Button
                      variant="primary"
                      onPress={() => {
                        const target = detailTask;
                        setDetailTask(null);
                        handleOpenProofSheet(target);
                      }}
                      leadingIcon={<Camera size={15} color="#FFFFFF" />}
                    >
                      Submit Proof
                    </Button>
                  </View>
                ) : null
              )}
            </View>
          ) : null
        }
      >
        {detailTask && (() => {
          const isCompleted = detailTask.status === 'completed';
          const isInReview = detailTask.status === 'in_review';
          const isInProgress = detailTask.status === 'in_progress';

          // Only the short-lived link the server signs for this task's proof.
          const photoUrl = detailTask.proofPhotoUrl || null;

          const gpsMatch = detailTask.proofNote?.match(/GPS Verified:\s*([0-9.-]+),\s*([0-9.-]+)/i);

          return (
            <View style={styles.detailBody}>
              {/* Top Header Box */}
              <View style={[styles.detailHeaderBox, { backgroundColor: t.colors.surfaceSunken, borderColor: t.colors.borderSubtle }]}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                  <StatusChip
                    status={
                      isCompleted
                        ? { key: 'completed', label: 'Completed ✓', tone: 'success' }
                        : isInReview
                        ? { key: 'in_review', label: 'In Review ⏳', tone: 'warning' }
                        : isInProgress
                        ? { key: 'in_progress', label: 'In Progress ⚙', tone: 'info' }
                        : { key: 'pending', label: 'Pending Start', tone: 'neutral' }
                    }
                    size="md"
                  />
                  {detailTask.priority && (
                    <View
                      style={[
                        styles.priorityPill,
                        {
                          backgroundColor:
                            detailTask.priority === 'HIGH' ? '#FEE2E2' : detailTask.priority === 'MEDIUM' ? '#FEF3C7' : '#E0E7FF',
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.priorityPillText,
                          {
                            color:
                              detailTask.priority === 'HIGH' ? '#B91C1C' : detailTask.priority === 'MEDIUM' ? '#B45309' : '#4338CA',
                          },
                        ]}
                      >
                        {detailTask.priority} PRIORITY
                      </Text>
                    </View>
                  )}
                </View>

                <Text style={[styles.detailTitle, { color: t.colors.textPrimary }]}>
                  {detailTask.title}
                </Text>

                {detailTask.description ? (
                  <Text style={[styles.detailDesc, { color: t.colors.textSecondary }]}>
                    {detailTask.description}
                  </Text>
                ) : (
                  <Text style={[styles.detailDesc, { color: t.colors.textTertiary, fontStyle: 'italic' }]}>
                    No additional description provided.
                  </Text>
                )}
              </View>

              {/* Status Banner */}
              <View
                style={[
                  styles.statusBanner,
                  {
                    backgroundColor: isCompleted
                      ? t.colors.status.success.bg
                      : isInReview
                      ? t.colors.status.warning.bg
                      : isInProgress
                      ? t.colors.status.info.bg
                      : t.colors.surfaceSunken,
                  },
                ]}
              >
                {isCompleted ? (
                  <CheckCircle size={15} color={t.colors.status.success.text} />
                ) : isInReview ? (
                  <Clock3 size={15} color={t.colors.status.warning.text} />
                ) : isInProgress ? (
                  <Clock3 size={15} color={t.colors.status.info.text} />
                ) : (
                  <AlertCircle size={15} color={t.colors.textSecondary} />
                )}
                <Text
                  style={[
                    styles.statusBannerText,
                    {
                      color: isCompleted
                        ? t.colors.status.success.text
                        : isInReview
                        ? t.colors.status.warning.text
                        : isInProgress
                        ? t.colors.status.info.text
                        : t.colors.textSecondary,
                      fontWeight: '600',
                    },
                  ]}
                >
                  {isCompleted
                    ? 'Completed'
                    : isInReview
                    ? 'Work Evidence Submitted · Awaiting Approval'
                    : isInProgress
                    ? 'Task Currently In Execution'
                    : 'Awaiting Employee to Start Execution'}
                </Text>
              </View>

              {/* Metadata Card */}
              <View style={[styles.detailCard, { backgroundColor: t.colors.surfaceDefault, borderColor: t.colors.borderDefault }]}>
                <Text style={[styles.sectionHeading, { color: t.colors.textPrimary }]}>Assignment & Schedule</Text>

                <View style={styles.detailRow}>
                  <View style={styles.detailItem}>
                    <User size={14} color={t.colors.brandPrimary} />
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.detailItemLabel, { color: t.colors.textTertiary }]}>Assigned By</Text>
                      <Text style={[styles.detailItemVal, { color: t.colors.textPrimary }]}>
                        {detailTask.assignedBy || '—'}
                      </Text>
                    </View>
                  </View>

                  <View style={styles.detailItem}>
                    <User size={14} color={t.colors.brandNavy} />
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.detailItemLabel, { color: t.colors.textTertiary }]}>Assigned To</Text>
                      <Text style={[styles.detailItemVal, { color: t.colors.textPrimary }]}>
                        {detailTask.assignedTo || '—'}
                      </Text>
                    </View>
                  </View>
                </View>

                <View style={[styles.divider, { backgroundColor: t.colors.borderSubtle, marginVertical: 8 }]} />

                <View style={styles.detailRow}>
                  <View style={styles.detailItem}>
                    <MapPin size={14} color={t.colors.accentPositive} />
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.detailItemLabel, { color: t.colors.textTertiary }]}>Work Location</Text>
                      <Text style={[styles.detailItemVal, { color: t.colors.textPrimary }]}>
                        {detailTask.location || 'Not set'}
                      </Text>
                    </View>
                  </View>

                  <View style={styles.detailItem}>
                    <Clock size={14} color={t.colors.textSecondary} />
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.detailItemLabel, { color: t.colors.textTertiary }]}>Due Deadline</Text>
                      <Text style={[styles.detailItemVal, { color: t.colors.textPrimary }]}>
                        {detailTask.dueDate
                          ? [detailTask.dueDate, detailTask.dueTime].filter(Boolean).join(' · ')
                          : detailTask.dueTime || 'No due date'}
                      </Text>
                    </View>
                  </View>
                </View>

                <View style={[styles.divider, { backgroundColor: t.colors.borderSubtle, marginVertical: 8 }]} />

                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Camera size={14} color={t.colors.brandPrimary} />
                  <Text style={[styles.detailItemLabel, { color: t.colors.textTertiary }]}>Policy Requirement:</Text>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: t.colors.brandPrimary }}>
                    {detailTask.proofRequirement === 'PHOTO'
                      ? 'Photo Evidence Required'
                      : detailTask.proofRequirement === 'FILE'
                      ? 'Document Upload Required'
                      : 'Standard Task'}
                  </Text>
                </View>
              </View>

              {/* Photo Evidence Section */}
              {photoUrl ? (
                <View style={[styles.detailCard, { backgroundColor: t.colors.surfaceDefault, borderColor: t.colors.borderDefault }]}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <CheckCircle size={15} color={t.colors.accentPositive} />
                      <Text style={[styles.sectionHeading, { color: t.colors.textPrimary, marginBottom: 0 }]}>
                        Submitted Photo Proof
                      </Text>
                    </View>
                    <TouchableOpacity
                      onPress={() => setPreviewPhotoUrl(photoUrl)}
                      style={[styles.zoomPill, { backgroundColor: t.colors.surfaceSunken, borderColor: t.colors.borderSubtle }]}
                    >
                      <Eye size={12} color={t.colors.brandPrimary} />
                      <Text style={{ fontSize: 11, fontWeight: '700', color: t.colors.brandPrimary }}>Tap to Zoom ↗</Text>
                    </TouchableOpacity>
                  </View>

                  <TouchableOpacity
                    activeOpacity={0.9}
                    onPress={() => setPreviewPhotoUrl(photoUrl)}
                    style={styles.detailPhotoContainer}
                  >
                    <Image source={{ uri: photoUrl }} style={styles.detailPhotoImage} resizeMode="cover" />
                    <View style={styles.detailPhotoOverlay}>
                      <View style={styles.detailPhotoOverlayBadge}>
                        <Eye size={12} color="#FFFFFF" />
                        <Text style={styles.detailPhotoOverlayText}>Full Screen Preview</Text>
                      </View>
                    </View>
                  </TouchableOpacity>

                  {gpsMatch && (
                    <View style={[styles.geoPill, { marginTop: 10, alignSelf: 'stretch' }]}>
                      <MapPin size={12} color={t.colors.brandPrimary} />
                      <Text style={[styles.geoPillText, { color: t.colors.brandNavy }]}>
                        Location in note: {gpsMatch[1]}°N, {gpsMatch[2]}°E
                      </Text>
                    </View>
                  )}
                </View>
              ) : isInReview || isCompleted ? (
                <View style={[styles.detailCard, { backgroundColor: t.colors.surfaceSunken, borderColor: t.colors.borderSubtle, alignItems: 'center', paddingVertical: 18 }]}>
                  <Camera size={26} color={t.colors.textTertiary} />
                  <Text style={[styles.emptyNoteTitle, { color: t.colors.textSecondary, marginTop: 8 }]}>
                    No Image Evidence Uploaded
                  </Text>
                  <Text style={[styles.emptyNoteDesc, { color: t.colors.textTertiary, textAlign: 'center', marginTop: 4 }]}>
                    This task was marked completed without photo proof attachments.
                  </Text>
                </View>
              ) : null}
            </View>
          );
        })()}
      </Sheet>

      {/* Full-screen Photo Proof Preview Modal */}
      <Modal
        visible={!!previewPhotoUrl}
        transparent
        animationType="fade"
        onRequestClose={() => setPreviewPhotoUrl(null)}
      >
        <View style={styles.photoModalBackdrop}>
          <TouchableOpacity
            style={styles.photoModalCloseBtn}
            onPress={() => setPreviewPhotoUrl(null)}
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          >
            <X size={22} color="#FFFFFF" />
          </TouchableOpacity>
          {previewPhotoUrl && (
            <Image
              source={{ uri: previewPhotoUrl }}
              style={styles.photoModalImage}
              resizeMode="contain"
            />
          )}
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    padding: 16,
    paddingBottom: 40,
    gap: 14,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  heading: {
    fontSize: 22,
    fontWeight: '800',
    letterSpacing: -0.4,
  },
  subheading: {
    fontSize: 12,
    marginTop: 2,
  },
  newTaskBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
  },
  newTaskBtnText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  filterRow: {
    flexDirection: 'row',
    gap: 8,
    paddingRight: 4,
  },
  filterTab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 16,
    paddingRight: 8,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
  },
  filterTabText: {
    fontSize: 13,
    fontWeight: '600',
  },
  filterCount: {
    minWidth: 22,
    height: 22,
    paddingHorizontal: 6,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterCountText: {
    fontSize: 11.5,
    fontWeight: '700',
  },
  loadingCard: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 30,
  },
  loadingText: {
    fontSize: 12,
    marginTop: 8,
  },
  emptyCard: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 36,
    paddingHorizontal: 20,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '700',
    marginTop: 10,
  },
  emptyBody: {
    fontSize: 12,
    textAlign: 'center',
    marginTop: 6,
    lineHeight: 18,
  },
  taskList: {
    gap: 10,
  },
  taskAccent: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: 4,
  },
  statusDisc: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statusDot: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  taskBody: {
    flex: 1,
    gap: 6,
  },
  taskTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  taskTags: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 1,
  },
  priorityTag: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
  },
  priorityTagText: {
    fontSize: 11,
    fontWeight: '700',
  },
  statusLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  dueTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  dueText: {
    fontSize: 12,
    fontWeight: '500',
  },
  taskCardTitle: {
    fontSize: 15.5,
    fontWeight: '700',
    lineHeight: 21,
  },
  assigneeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  assigneeText: {
    fontSize: 12.5,
    flexShrink: 1,
  },
  proofTag: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  proofTagText: {
    fontSize: 12,
    fontWeight: '600',
  },
  taskCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    overflow: 'hidden',
    borderRadius: 16,
    borderWidth: 1,
    paddingVertical: 14,
    paddingLeft: 16,
    paddingRight: 10,
    shadowColor: 'rgba(0, 0, 0, 0.02)',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 1,
    shadowRadius: 6,
    elevation: 1,
  },
  taskTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  priorityPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  priorityPillText: {
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  timeTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  timeText: {
    fontSize: 11,
    fontWeight: '500',
  },
  taskTitle: {
    fontSize: 15,
    fontWeight: '700',
    marginBottom: 4,
  },
  taskDesc: {
    fontSize: 12,
    lineHeight: 17,
    marginBottom: 8,
  },
  metaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    marginTop: 4,
  },
  metaItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  metaText: {
    fontSize: 11,
  },
  proofBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: '#EFF6FF',
    alignSelf: 'flex-start',
  },
  proofBadgeText: {
    fontSize: 10,
    fontWeight: '600',
  },
  divider: {
    height: 1,
    marginVertical: 10,
  },
  taskFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
  },
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
  },
  actionBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  statusBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    flex: 1,
  },
  statusBannerText: {
    fontSize: 11,
    fontWeight: '600',
  },
  sheetBody: {
    paddingVertical: 8,
  },
  photoBox: {
    marginTop: 14,
    padding: 14,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#93C5FD',
    backgroundColor: '#F0F9FF',
    borderRadius: 12,
    alignItems: 'center',
    gap: 4,
  },
  photoBoxTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  photoBoxSubtitle: {
    fontSize: 11,
    textAlign: 'center',
  },
  modalActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    width: '100%',
  },
  label: {
    fontSize: 12,
    fontWeight: '700',
    marginBottom: 6,
  },
  selectorRow: {
    flexDirection: 'row',
    gap: 8,
  },
  selectorBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
  },
  selectorText: {
    fontSize: 12,
    fontWeight: '600',
  },
  dropdownContainer: {
    marginBottom: 12,
  },
  dropdownTrigger: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1.5,
  },
  dropdownLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
    marginRight: 8,
  },
  avatarCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dropdownSelectedName: {
    fontSize: 13,
    fontWeight: '700',
  },
  dropdownSelectedMeta: {
    fontSize: 11,
    marginTop: 2,
  },
  dropdownMenu: {
    marginTop: 6,
    borderRadius: 12,
    borderWidth: 1,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.1,
    shadowRadius: 8,
    elevation: 4,
  },
  dropdownEmpty: {
    padding: 14,
    alignItems: 'center',
  },
  dropdownItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
  },
  dropdownItemLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
    marginRight: 8,
  },
  itemAvatar: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dropdownItemName: {
    fontSize: 13,
  },
  dropdownItemSub: {
    fontSize: 11,
    marginTop: 1,
  },
  capturedPhotoCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    marginTop: 14,
  },
  capturedPhotoThumb: {
    width: 56,
    height: 56,
    borderRadius: 8,
    backgroundColor: '#CBD5E1',
  },
  capturedPhotoTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  geoPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: '#EFF6FF',
    alignSelf: 'flex-start',
  },
  geoPillText: {
    fontSize: 10,
    fontWeight: '600',
  },
  submittedProofContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    marginTop: 8,
  },
  submittedProofThumb: {
    width: 48,
    height: 48,
    borderRadius: 6,
    backgroundColor: '#CBD5E1',
  },
  submittedProofTitle: {
    fontSize: 12,
    fontWeight: '700',
  },
  submittedProofNote: {
    fontSize: 11,
    marginTop: 2,
  },
  proofPickerRow: {
    flexDirection: 'row',
    gap: 10,
  },
  proofPickerBtn: {
    flex: 1,
    padding: 14,
    borderRadius: 12,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  proofPickerBtnTitle: {
    fontSize: 13,
    fontWeight: '700',
    textAlign: 'center',
  },
  proofPickerBtnSub: {
    fontSize: 10,
    textAlign: 'center',
  },
  photoModalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.94)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  photoModalCloseBtn: {
    position: 'absolute',
    top: 50,
    right: 20,
    zIndex: 20,
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255, 255, 255, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  photoModalImage: {
    width: '100%',
    height: '82%',
    borderRadius: 8,
  },
  cardTapAffordance: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 3,
    marginTop: 8,
    paddingTop: 4,
  },
  cardTapText: {
    fontSize: 11,
    fontWeight: '500',
  },
  detailBody: {
    gap: 12,
    paddingTop: 4,
    paddingBottom: 20,
  },
  detailHeaderBox: {
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
  },
  detailTitle: {
    fontSize: 18,
    fontWeight: '700',
    lineHeight: 24,
    letterSpacing: -0.2,
    marginBottom: 6,
  },
  detailDesc: {
    fontSize: 13,
    lineHeight: 19,
  },
  detailCard: {
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    gap: 8,
  },
  sectionHeading: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.3,
    textTransform: 'uppercase',
    marginBottom: 8,
  },
  detailRow: {
    flexDirection: 'row',
    gap: 12,
  },
  detailItem: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  detailItemLabel: {
    fontSize: 11,
    fontWeight: '500',
  },
  detailItemVal: {
    fontSize: 12.5,
    fontWeight: '600',
    marginTop: 1,
  },
  zoomPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 12,
    borderWidth: 1,
  },
  detailPhotoContainer: {
    width: '100%',
    height: 190,
    borderRadius: 12,
    overflow: 'hidden',
    position: 'relative',
    backgroundColor: '#0F172A',
  },
  detailPhotoImage: {
    width: '100%',
    height: '100%',
  },
  detailPhotoOverlay: {
    position: 'absolute',
    bottom: 8,
    right: 8,
  },
  detailPhotoOverlayBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(0, 0, 0, 0.65)',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 10,
  },
  detailPhotoOverlayText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '600',
  },
  noteBox: {
    padding: 10,
    borderRadius: 8,
    borderWidth: 1,
  },
  noteBoxLabel: {
    fontSize: 11,
    fontWeight: '600',
    marginBottom: 2,
  },
  noteBoxContent: {
    fontSize: 12,
    lineHeight: 16,
  },
  emptyNoteTitle: {
    fontSize: 13,
    fontWeight: '600',
  },
  emptyNoteDesc: {
    fontSize: 11.5,
    paddingHorizontal: 16,
  },
});

